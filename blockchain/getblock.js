/**
 * Scan a single block and find pool/pair addresses that emitted:
 * - Swap
 * - Add Liquidity
 * - Remove Liquidity
 *
 * for Uniswap V2 (Pair) and Uniswap V3 (Pool).
 *
 * Usage:
 *   RPC_URL=... BLOCK_NUMBER=... node scan_uniswap_pools_in_block.cjs
 *   or:
 *   node scan_uniswap_pools_in_block.cjs <rpc_url> <block_number>
 */

const { ethers } = require("ethers");

function getEnvOrArg(name, idx) {
    return process.env[name] || process.argv[idx];
}

function uniqPush(map, key, value) {
    if (!map.has(key)) map.set(key, new Set());
    map.get(key).add(value);
}

function setToSortedArray(set) {
    return Array.from(set).sort((a, b) => a.localeCompare(b));
}

async function main() {
    const RPC_URL = getEnvOrArg("RPC_URL", 2) || "https://still-frosty-county.quiknode.pro/ecd5b54a013b4aa1a28cca4148aa9a55a3164629";
    const BLOCK_NUMBER_RAW = getEnvOrArg("BLOCK_NUMBER", 3) || 24201915;

    if (!RPC_URL) throw new Error("Missing RPC_URL (env RPC_URL or arg1)");
    if (!BLOCK_NUMBER_RAW) throw new Error("Missing BLOCK_NUMBER (env BLOCK_NUMBER or arg2)");

    const blockNumber = Number(BLOCK_NUMBER_RAW);
    if (!Number.isFinite(blockNumber) || blockNumber <= 0) {
        throw new Error("BLOCK_NUMBER must be a positive integer");
    }

    const provider = new ethers.JsonRpcProvider(RPC_URL);

    // --- Uniswap V2 Pair events ---
    // Swap(address,uint256,uint256,uint256,uint256,address)
    // Mint(address,uint256,uint256)   -> add liquidity
    // Burn(address,uint256,uint256,address) -> remove liquidity
    const V2_EVENTS = [
        "event Swap(address indexed sender, uint256 amount0In, uint256 amount1In, uint256 amount0Out, uint256 amount1Out, address indexed to)",
        "event Mint(address indexed sender, uint256 amount0, uint256 amount1)",
        "event Burn(address indexed sender, uint256 amount0, uint256 amount1, address indexed to)",
    ];
    const v2Iface = new ethers.Interface(V2_EVENTS);

    const v2SwapTopic = ethers.id("Swap(address,uint256,uint256,uint256,uint256,address)");
    const v2MintTopic = ethers.id("Mint(address,uint256,uint256)");
    const v2BurnTopic = ethers.id("Burn(address,uint256,uint256,address)");

    // --- Uniswap V3 Pool events ---
    // Swap(address,address,int256,int256,uint160,uint128,int24)
    // Mint(address,address,int24,int24,uint128,uint256,uint256) -> add liquidity (position increase)
    // Burn(address,int24,int24,uint128,uint256,uint256)         -> remove liquidity (position decrease)
    // Collect(...) isn't strictly add/remove, but often accompanies (fees collection). Keep optional.
    const V3_EVENTS = [
        "event Swap(address indexed sender, address indexed recipient, int256 amount0, int256 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick)",
        "event Mint(address sender, address indexed owner, int24 indexed tickLower, int24 indexed tickUpper, uint128 amount, uint256 amount0, uint256 amount1)",
        "event Burn(address indexed owner, int24 indexed tickLower, int24 indexed tickUpper, uint128 amount, uint256 amount0, uint256 amount1)",
        "event Collect(address indexed owner, address recipient, int24 indexed tickLower, int24 indexed tickUpper, uint128 amount0, uint128 amount1)",
    ];
    const v3Iface = new ethers.Interface(V3_EVENTS);

    const v3SwapTopic = ethers.id("Swap(address,address,int256,int256,uint160,uint128,int24)");
    const v3MintTopic = ethers.id("Mint(address,address,int24,int24,uint128,uint256,uint256)");
    const v3BurnTopic = ethers.id("Burn(address,int24,int24,uint128,uint256,uint256)");
    const v3CollectTopic = ethers.id("Collect(address,address,int24,int24,uint128,uint128)");

    // Combine all topics for a single getLogs call using OR on topic0
    const topic0Or = [
        v2SwapTopic, v2MintTopic, v2BurnTopic,
        v3SwapTopic, v3MintTopic, v3BurnTopic, v3CollectTopic,
    ];

    const logs = await provider.getLogs({
        fromBlock: blockNumber,
        toBlock: blockNumber,
        topics: [topic0Or],
    });

    // Results
    const v2SwapPools = new Set();
    const v2AddPools = new Set();
    const v2RemovePools = new Set();

    const v3SwapPools = new Set();
    const v3AddPools = new Set();
    const v3RemovePools = new Set();
    const v3CollectPools = new Set();

    // Optional: store sample tx hashes per (category)
    const samples = {
        v2: { swap: new Map(), add: new Map(), remove: new Map() },
        v3: { swap: new Map(), add: new Map(), remove: new Map(), collect: new Map() },
    };
    // helper to keep up to N tx hashes
    function addSample(map, poolAddr, txHash, max = 3) {
        if (!map.has(poolAddr)) map.set(poolAddr, []);
        const arr = map.get(poolAddr);
        if (arr.length < max && !arr.includes(txHash)) arr.push(txHash);
    }

    for (const log of logs) {
        const poolAddr = log.address.toLowerCase();
        const t0 = log.topics[0];

        if (t0 === v2SwapTopic) {
            v2SwapPools.add(poolAddr);
            addSample(samples.v2.swap, poolAddr, log.transactionHash);
            // v2Iface.parseLog(log) // nếu bạn muốn đọc amount0In/out...
        } else if (t0 === v2MintTopic) {
            v2AddPools.add(poolAddr);
            addSample(samples.v2.add, poolAddr, log.transactionHash);
        } else if (t0 === v2BurnTopic) {
            v2RemovePools.add(poolAddr);
            addSample(samples.v2.remove, poolAddr, log.transactionHash);
        } else if (t0 === v3SwapTopic) {
            v3SwapPools.add(poolAddr);
            addSample(samples.v3.swap, poolAddr, log.transactionHash);
            // v3Iface.parseLog(log)
        } else if (t0 === v3MintTopic) {
            v3AddPools.add(poolAddr);
            addSample(samples.v3.add, poolAddr, log.transactionHash);
        } else if (t0 === v3BurnTopic) {
            v3RemovePools.add(poolAddr);
            addSample(samples.v3.remove, poolAddr, log.transactionHash);
        } else if (t0 === v3CollectTopic) {
            v3CollectPools.add(poolAddr);
            addSample(samples.v3.collect, poolAddr, log.transactionHash);
        }
    }

    const out = {
        blockNumber: blockNumber,
        totalLogsMatched: logs.length,
        uniswapV2: {
            swapPools: setToSortedArray(v2SwapPools),
            addLiquidityPools: setToSortedArray(v2AddPools),
            removeLiquidityPools: setToSortedArray(v2RemovePools),
            samples: {
                swap: Object.fromEntries(samples.v2.swap),
                add: Object.fromEntries(samples.v2.add),
                remove: Object.fromEntries(samples.v2.remove),
            },
        },
        uniswapV3: {
            swapPools: setToSortedArray(v3SwapPools),
            addLiquidityPools: setToSortedArray(v3AddPools),
            removeLiquidityPools: setToSortedArray(v3RemovePools),
            collectPools: setToSortedArray(v3CollectPools),
            samples: {
                swap: Object.fromEntries(samples.v3.swap),
                add: Object.fromEntries(samples.v3.add),
                remove: Object.fromEntries(samples.v3.remove),
                collect: Object.fromEntries(samples.v3.collect),
            },
        },
    };

    console.log(JSON.stringify(out, null, 2));
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
