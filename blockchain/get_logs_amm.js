/**
 * Scan a block range and find pool/pair addresses that emitted:
 * - Swap
 * - Add Liquidity
 * - Remove Liquidity
 *
 * Covers:
 * - Uniswap V2 (Pair): Swap / Mint / Burn
 * - Uniswap V3 (Pool): Swap / Mint / Burn / Collect
 * - Balancer V2 (Vault): Swap / PoolBalanceChanged (Join+Exit)  -> resolve poolId => poolAddress
 *   (Works for BOTH Weighted + Stable + ComposableStable because all go through Vault)
 * - Curve (Pool contracts): TokenExchange / AddLiquidity / RemoveLiquidity... (common set)
 *
 * Notes:
 * - Detects by event signatures; forks may match too.
 * - Curve has no central vault; events come from pool contracts directly.
 *
 * Run:
 *   node scan_dex_pools_range.cjs
 */

const { ethers } = require("ethers");

// =========================
// FIXED CONFIG (assumptions)
// =========================
const CHAIN = {
    name: "ethereum",
    chainId: 1,
    rpcUrl: "https://still-frosty-county.quiknode.pro/ecd5b54a013b4aa1a28cca4148aa9a55a3164629",
};

// Chunk size (how many blocks per getLogs call)
const CHUNK_SIZE = 250;

// Optional: print progress
const VERBOSE = false;

// Balancer V2 Vault (Ethereum mainnet)
const BALANCER_V2_VAULT = "0xBA12222222228d8Ba445958a75a0704d566BF2C8";

// Concurrency for resolving Balancer poolId -> poolAddress
const RESOLVE_CONCURRENCY = 25;

// =========================
// Minimal ABIs
// =========================
const BALANCER_VAULT_ABI = [
    "event Swap(bytes32 indexed poolId, address indexed tokenIn, address indexed tokenOut, uint256 amountIn, uint256 amountOut)",
    "event PoolBalanceChanged(bytes32 indexed poolId, address indexed liquidityProvider, address[] tokens, int256[] deltas, uint256[] protocolFeeAmounts)",
    "function getPool(bytes32 poolId) view returns (address pool, uint8 specialization)",
];

// =========================
// Helpers
// =========================
function setToSortedArray(set) {
    return Array.from(set)
}

function addSample(map, key, txHash, max = 3) {
    if (!map.has(key)) map.set(key, []);
    const arr = map.get(key);
    if (arr.length < max && !arr.includes(txHash)) arr.push(txHash);
}

function clamp(n, lo, hi) {
    return Math.max(lo, Math.min(hi, n));
}

async function mapLimit(items, limit, fn) {
    const out = new Array(items.length);
    let i = 0;

    async function worker() {
        while (true) {
            const idx = i++;
            if (idx >= items.length) return;
            out[idx] = await fn(items[idx], idx);
        }
    }

    const workers = [];
    const n = Math.min(limit, items.length);
    for (let k = 0; k < n; k++) workers.push(worker());
    await Promise.all(workers);
    return out;
}

async function getAmmFromLog(START_BLOCK, END_BLOCK) {
    if (!CHAIN.rpcUrl) throw new Error("Missing rpcUrl in CHAIN config");
    if (!Number.isInteger(START_BLOCK) || !Number.isInteger(END_BLOCK) || START_BLOCK <= 0 || END_BLOCK <= 0) {
        throw new Error("START_BLOCK/END_BLOCK must be positive integers");
    }
    if (END_BLOCK < START_BLOCK) throw new Error("END_BLOCK must be >= START_BLOCK");

    const chunkSize = clamp(CHUNK_SIZE, 1, 5000);
    const provider = new ethers.JsonRpcProvider(CHAIN.rpcUrl);

    // -------------------------
    // Uniswap topics
    // -------------------------
    // V2
    const v2SwapTopic = ethers.id("Swap(address,uint256,uint256,uint256,uint256,address)");
    const v2MintTopic = ethers.id("Mint(address,uint256,uint256)");
    const v2BurnTopic = ethers.id("Burn(address,uint256,uint256,address)");

    // V3
    const v3SwapTopic = ethers.id("Swap(address,address,int256,int256,uint160,uint128,int24)");
    const v3MintTopic = ethers.id("Mint(address,address,int24,int24,uint128,uint256,uint256)");
    const v3BurnTopic = ethers.id("Burn(address,int24,int24,uint128,uint256,uint256)");
    const v3CollectTopic = ethers.id("Collect(address,address,int24,int24,uint128,uint128)");

    // -------------------------
    // Balancer V2 topics (Vault-only)
    // -------------------------
    const balSwapTopic = ethers.id("Swap(bytes32,address,address,uint256,uint256)");
    const balPoolBalanceChangedTopic = ethers.id("PoolBalanceChanged(bytes32,address,address[],int256[],uint256[])");

    // -------------------------
    // Curve topics (common across many StableSwap/MetaPool variants)
    // -------------------------
    const curveTokenExchangeTopic = ethers.id("TokenExchange(address,int128,uint256,int128,uint256)");
    const curveTokenExchangeUnderlyingTopic = ethers.id("TokenExchangeUnderlying(address,int128,uint256,int128,uint256)");
    const curveAddLiquidityTopic = ethers.id("AddLiquidity(address,uint256[],uint256[],uint256,uint256)");
    const curveRemoveLiquidityTopic = ethers.id("RemoveLiquidity(address,uint256[],uint256)");
    const curveRemoveLiquidityOneTopic = ethers.id("RemoveLiquidityOne(address,uint256,uint256)");
    const curveRemoveLiquidityImbalanceTopic = ethers.id("RemoveLiquidityImbalance(address,uint256[],uint256[])");

  
    const curveSwapIface = new ethers.Interface([
        "event TokenExchange(address indexed buyer,int128 sold_id,uint256 tokens_sold,int128 bought_id,uint256 tokens_bought)",
        "event TokenExchangeUnderlying(address indexed buyer,int128 sold_id,uint256 tokens_sold,int128 bought_id,uint256 tokens_bought)",
      ]);


    // -------------------------
    // Combined getLogs filters
    //   - For Uniswap/Curve we scan all addresses (topic0 OR)
    //   - For Balancer we scan ONLY the Vault address to avoid false positives
    // -------------------------
    const uniAndCurveTopic0Or = [
        v2SwapTopic, v2MintTopic, v2BurnTopic,
        v3SwapTopic, v3MintTopic, v3BurnTopic, v3CollectTopic,
        curveTokenExchangeTopic, curveTokenExchangeUnderlyingTopic,
        curveAddLiquidityTopic, curveRemoveLiquidityTopic,
        curveRemoveLiquidityOneTopic, curveRemoveLiquidityImbalanceTopic,
    ];

    const balancerTopic0Or = [balSwapTopic, balPoolBalanceChangedTopic];

    // -------------------------
    // Aggregation
    // -------------------------
    const agg = {
        uniswapV2: {
            swapPools: new Set(),
            addLiquidityPools: new Set(),
            removeLiquidityPools: new Set(),
            samples: { swap: new Map(), add: new Map(), remove: new Map() },
        },

        uniswapV3: {
            swapPools: new Set(),
            addLiquidityPools: new Set(),
            removeLiquidityPools: new Set(),
            collectPools: new Set(),
            samples: { swap: new Map(), add: new Map(), remove: new Map(), collect: new Map() },
        },

        balancerV2: {
            swapPoolIds: new Set(),
            joinExitPoolIds: new Set(),
            // resolved addresses
            swapPools: new Set(),
            addRemoveLiquidityPools: new Set(),
            // samples by poolId (bytes32)
            samples: { swap: new Map(), joinExit: new Map() },
        },

        curve: {
            swapPools: new Set(),
            addLiquidityPools: new Set(),
            removeLiquidityPools: new Set(),
            samples: { swap: new Map(), add: new Map(), remove: new Map() },
        },
    };

    const totalBlocks = END_BLOCK - START_BLOCK + 1;
    if (VERBOSE) {
        console.log(`--- Scan start (${CHAIN.name}) ---`);
        console.log(`RPC: ${CHAIN.rpcUrl}`);
        console.log(`Range: ${START_BLOCK} -> ${END_BLOCK} (${totalBlocks} blocks)`);
        console.log(`Chunk size: ${chunkSize}`);
        console.log(`Balancer Vault: ${BALANCER_V2_VAULT}\n`);
    }

    // Balancer vault contract
    const vault = new ethers.Contract(BALANCER_V2_VAULT, BALANCER_VAULT_ABI, provider);

    // -------------------------
    // Scan chunks
    // -------------------------
    for (let from = START_BLOCK; from <= END_BLOCK; from += chunkSize) {
        const to = Math.min(from + chunkSize - 1, END_BLOCK);

        // 1) Uniswap + Curve logs (all addresses)
        let logs1 = [];
        try {
            logs1 = await provider.getLogs({
                fromBlock: from,
                toBlock: to,
                topics: [uniAndCurveTopic0Or],
            });
        } catch (e) {
            throw new Error(`getLogs failed (Uniswap+Curve) for range ${from}-${to}: ${e?.message || e}`);
        }

        // 2) Balancer logs (Vault only)
        let logs2 = [];
        try {
            logs2 = await provider.getLogs({
                fromBlock: from,
                toBlock: to,
                address: BALANCER_V2_VAULT,
                topics: [balancerTopic0Or],
            });
        } catch (e) {
            throw new Error(`getLogs failed (Balancer Vault) for range ${from}-${to}: ${e?.message || e}`);
        }

        const logs = logs1.concat(logs2);

        // Parse logs
        for (const log of logs1) {
            const addr = log.address.toLowerCase();
            const t0 = log.topics[0];

            // Uniswap V2
            if (t0 === v2SwapTopic) {
                agg.uniswapV2.swapPools.add({
                    address: addr,
                    index : [0, 1]
                });

                addSample(agg.uniswapV2.samples.swap, addr, log.transactionHash);
            } else if (t0 === v2MintTopic) {
                agg.uniswapV2.addLiquidityPools.add(addr);
                addSample(agg.uniswapV2.samples.add, addr, log.transactionHash);
            } else if (t0 === v2BurnTopic) {
                agg.uniswapV2.removeLiquidityPools.add(addr);
                addSample(agg.uniswapV2.samples.remove, addr, log.transactionHash);
            }

            // Uniswap V3
            else if (t0 === v3SwapTopic) {
                agg.uniswapV3.swapPools.add({
                    address: addr,
                    index : [0, 1]
                });
                addSample(agg.uniswapV3.samples.swap, addr, log.transactionHash);
            } else if (t0 === v3MintTopic) {
                agg.uniswapV3.addLiquidityPools.add(addr);
                addSample(agg.uniswapV3.samples.add, addr, log.transactionHash);
            } else if (t0 === v3BurnTopic) {
                agg.uniswapV3.removeLiquidityPools.add(addr);
                addSample(agg.uniswapV3.samples.remove, addr, log.transactionHash);
            } else if (t0 === v3CollectTopic) {
                agg.uniswapV3.collectPools.add(addr);
                addSample(agg.uniswapV3.samples.collect, addr, log.transactionHash);
            }

            // Curve
            else if (t0 === curveTokenExchangeTopic || t0 === curveTokenExchangeUnderlyingTopic) {
                const parsed = curveSwapIface.parseLog(log);
                let soldIndex = Number(parsed.args.sold_id)
                let boughtIndex = Number(parsed.args.bought_id)
            
                agg.curve.swapPools.add({
                    address: addr,
                    index : [Math.min(soldIndex, boughtIndex), Math.max(soldIndex, boughtIndex)]
                });
                addSample(agg.curve.samples.swap, addr, log.transactionHash);
            } else if (t0 === curveAddLiquidityTopic) {
                agg.curve.addLiquidityPools.add(addr);
                addSample(agg.curve.samples.add, addr, log.transactionHash);
            } else if (
                t0 === curveRemoveLiquidityTopic ||
                t0 === curveRemoveLiquidityOneTopic ||
                t0 === curveRemoveLiquidityImbalanceTopic
            ) {
                agg.curve.removeLiquidityPools.add(addr);
                addSample(agg.curve.samples.remove, addr, log.transactionHash);
            }
        }

        // Balancer (Vault-only logs)
        for (const log of logs2) {
            const t0 = log.topics[0];

            if (t0 === balSwapTopic) {
                // poolId is indexed => topics[1]
                const poolId = log.topics[1];
                agg.balancerV2.swapPoolIds.add(poolId);
                addSample(agg.balancerV2.samples.swap, poolId, log.transactionHash);
            } else if (t0 === balPoolBalanceChangedTopic) {
                const poolId = log.topics[1];
                agg.balancerV2.joinExitPoolIds.add(poolId);
                addSample(agg.balancerV2.samples.joinExit, poolId, log.transactionHash);
            }
        }

        if (VERBOSE) {
            const done = to - START_BLOCK + 1;
            const pct = ((done / totalBlocks) * 100).toFixed(1);
            console.log(
                `Scanned ${from}-${to} | uni+curve logs=${logs1.length} | balancer logs=${logs2.length} | progress=${pct}%`
            );
        }
    }

    // -------------------------
    // Resolve Balancer poolId -> poolAddress
    // -------------------------
    const swapPoolIds = Array.from(agg.balancerV2.swapPoolIds);
    const joinExitPoolIds = Array.from(agg.balancerV2.joinExitPoolIds);

    const allPoolIds = Array.from(new Set([...swapPoolIds, ...joinExitPoolIds]));

    if (VERBOSE) {
        console.log(`\nResolving Balancer poolIds: ${allPoolIds.length} unique...`);
    }

    const resolved = new Map(); // poolId -> poolAddress(lower)
    await mapLimit(allPoolIds, RESOLVE_CONCURRENCY, async (poolId) => {
        try {
            const r = await vault.getPool(poolId);
            const poolAddr = String(r.pool).toLowerCase();
            resolved.set(poolId, poolAddr);
        } catch {
            // ignore failures (should be rare)
        }
    });

    for (const pid of swapPoolIds) {
        const a = resolved.get(pid);
        if (a) agg.balancerV2.swapPools.add(a);
    }
    for (const pid of joinExitPoolIds) {
        const a = resolved.get(pid);
        if (a) agg.balancerV2.addRemoveLiquidityPools.add(a);
    }
   
    const out = {
        uniswapV2: {
            swapPools: setToSortedArray(agg.uniswapV2.swapPools),
            addLiquidityPools: setToSortedArray(agg.uniswapV2.addLiquidityPools),
            removeLiquidityPools: setToSortedArray(agg.uniswapV2.removeLiquidityPools),
            samples: {
                swap: Object.fromEntries(agg.uniswapV2.samples.swap),
                add: Object.fromEntries(agg.uniswapV2.samples.add),
                remove: Object.fromEntries(agg.uniswapV2.samples.remove),
            },
        },

        uniswapV3: {
            swapPools: setToSortedArray(agg.uniswapV3.swapPools),
            addLiquidityPools: setToSortedArray(agg.uniswapV3.addLiquidityPools),
            removeLiquidityPools: setToSortedArray(agg.uniswapV3.removeLiquidityPools),
            collectPools: setToSortedArray(agg.uniswapV3.collectPools),
            samples: {
                swap: Object.fromEntries(agg.uniswapV3.samples.swap),
                add: Object.fromEntries(agg.uniswapV3.samples.add),
                remove: Object.fromEntries(agg.uniswapV3.samples.remove),
                collect: Object.fromEntries(agg.uniswapV3.samples.collect),
            },
        },

        balancerV2: {
            vault: BALANCER_V2_VAULT,
            //swapPools: setToSortedArray(agg.balancerV2.swapPools),
            swapPools: [],
            addRemoveLiquidityPools: setToSortedArray(agg.balancerV2.addRemoveLiquidityPools),
            poolIds: {
                swap: swapPoolIds,
                joinExit: joinExitPoolIds,
            },
            // keep samples by poolId (poolId->txHashes)
            samplesByPoolId: {
                swap: Object.fromEntries(agg.balancerV2.samples.swap),
                joinExit: Object.fromEntries(agg.balancerV2.samples.joinExit),
            },
        },

        curve: {
            swapPools: setToSortedArray(agg.curve.swapPools),
            addLiquidityPools: setToSortedArray(agg.curve.addLiquidityPools),
            removeLiquidityPools: setToSortedArray(agg.curve.removeLiquidityPools),
            samples: {
                swap: Object.fromEntries(agg.curve.samples.swap),
                add: Object.fromEntries(agg.curve.samples.add),
                remove: Object.fromEntries(agg.curve.samples.remove),
            },
        },
    };
    return out
}

module.exports = {
    getAmmFromLog
}