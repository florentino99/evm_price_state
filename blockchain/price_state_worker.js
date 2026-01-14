/**
 * npm i ethers
 * node watch-uniswap-pools.js
 *
 * Env:
 *   RPC_URL=...
 *   START_MODE=latest        (latest | latest_minus_confirmations)
 *   CONFIRMATIONS=2          (default 2)
 *   POLL_MS=3000             (default 3000)
 */

import { ethers } from "ethers";

const RPC_URL = process.env.RPC_URL || "https://still-frosty-county.quiknode.pro/ecd5b54a013b4aa1a28cca4148aa9a55a3164629";
if (!RPC_URL) {
    console.error("Missing RPC_URL env var");
    process.exit(1);
}

const CONFIRMATIONS = Number(process.env.CONFIRMATIONS ?? "2");
const POLL_MS = Number(process.env.POLL_MS ?? "3000");
const START_MODE = (process.env.START_MODE ?? "latest").toLowerCase();

// Ethereum mainnet official factories
const UNISWAP_V2_FACTORY = "0x5C69bEe701ef814a2B6a3EDD4B1652CB9cc5aA6f";
const UNISWAP_V3_FACTORY = "0x1F98431c8aD98523631AE4a59f267346ea31F984";

// Minimal ABIs
const V2_FACTORY_ABI = [
    "event PairCreated(address indexed token0, address indexed token1, address pair, uint256)",
];

const V3_FACTORY_ABI = [
    "event PoolCreated(address indexed token0, address indexed token1, uint24 indexed fee, int24 tickSpacing, address pool)",
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function scanBlock(provider, blockNumber, v2Iface, v3Iface, v2Topic0, v3Topic0) {
    const [v2Logs, v3Logs] = await Promise.all([
        provider.getLogs({
            address: UNISWAP_V2_FACTORY,
            fromBlock: blockNumber,
            toBlock: blockNumber,
            topics: [v2Topic0],
        }),
        provider.getLogs({
            address: UNISWAP_V3_FACTORY,
            fromBlock: blockNumber,
            toBlock: blockNumber,
            topics: [v3Topic0],
        }),
    ]);

    const v2Pairs = v2Logs.map((log) => {
        const parsed = v2Iface.parseLog(log);
        return {
            txHash: log.transactionHash,
            token0: parsed.args.token0,
            token1: parsed.args.token1,
            pair: parsed.args.pair,
        };
    });

    const v3Pools = v3Logs.map((log) => {
        const parsed = v3Iface.parseLog(log);
        return {
            txHash: log.transactionHash,
            token0: parsed.args.token0,
            token1: parsed.args.token1,
            fee: Number(parsed.args.fee),
            tickSpacing: Number(parsed.args.tickSpacing),
            pool: parsed.args.pool,
        };
    });

    if (v2Pairs.length === 0 && v3Pools.length === 0) return null;

    const block = await provider.getBlock(blockNumber);
    const tsISO = block?.timestamp ? new Date(block.timestamp * 1000).toISOString() : null;

    return {
        blockNumber,
        blockHash: block?.hash ?? null,
        timestampISO: tsISO,
        uniswapV2: { pairCreatedCount: v2Pairs.length, pairs: v2Pairs },
        uniswapV3: { poolCreatedCount: v3Pools.length, pools: v3Pools },
    };
}

async function main() {
    const provider = new ethers.JsonRpcProvider(RPC_URL);
    const net = await provider.getNetwork();

    const v2Iface = new ethers.Interface(V2_FACTORY_ABI);
    const v3Iface = new ethers.Interface(V3_FACTORY_ABI);

    const v2Topic0 = v2Iface.getEvent("PairCreated").topicHash;
    const v3Topic0 = v3Iface.getEvent("PoolCreated").topicHash;

    const latest = await provider.getBlockNumber();

   
    let nextBlock;
    if (START_MODE === "latest_minus_confirmations") {
        nextBlock = Math.max(0, latest - CONFIRMATIONS);
    } else {
        nextBlock = latest; 
    }

    console.log(
        JSON.stringify(
            {
                network: net.name,
                chainId: Number(net.chainId),
                startLatest: latest,
                startFrom: nextBlock,
                confirmations: CONFIRMATIONS,
                pollMs: POLL_MS,
            },
            null,
            2
        )
    );

    // Main loop: process sequential blocks as they become "safe"
    while (true) {
        try {
            const currentLatest = await provider.getBlockNumber();
            const safeTip = currentLatest - CONFIRMATIONS;

            if (nextBlock <= safeTip) {
                // catch up all available blocks
                console.log("nextBlock", nextBlock)
                while (nextBlock <= safeTip) {
                    const res = await scanBlock(
                        provider,
                        nextBlock,
                        v2Iface,
                        v3Iface,
                        v2Topic0,
                        v3Topic0
                    );

                    if (res) {
                        // Print only blocks that have pool/pair creation
                        console.log(JSON.stringify(res, null, 2));
                    }

                    nextBlock += 1;
                }
            } else {
                // nothing new yet
                await sleep(POLL_MS);
            }
        } catch (err) {
            console.error("Loop error:", err?.message ?? err);
            // simple backoff
            await sleep(Math.max(POLL_MS, 3000));
        }
    }
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
