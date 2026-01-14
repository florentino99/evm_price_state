/**
 * Balancer v3 — quote EXACT_IN swap using Router query function:
 *   querySwapSingleTokenExactIn(pool, tokenIn, tokenOut, exactAmountIn, sender, userData) -> amountOut
 *
 * Output:
 *   tokenIn, amountIn
 *   tokenOut, amountOut
 *
 * Docs: Balancer Router query functions simulate swaps off-chain. :contentReference[oaicite:2]{index=2}
 */

require("dotenv").config({ quiet: true });

// Polyfills for older Node (pre-18)
if (typeof globalThis.AbortController === "undefined") {
    globalThis.AbortController = require("abort-controller");
}
if (typeof globalThis.fetch === "undefined") {
    const fetch = require("node-fetch"); // v2
    globalThis.fetch = fetch;
    globalThis.Headers = fetch.Headers;
    globalThis.Request = fetch.Request;
    globalThis.Response = fetch.Response;
}

const { ethers } = require("ethers");

const IERC20MetadataABI = [
    "function symbol() view returns (string)",
    "function decimals() view returns (uint8)",
];

// Balancer v3 Router query (single pool, exactIn) :contentReference[oaicite:3]{index=3}
const IRouterABI = [
    "function querySwapSingleTokenExactIn(address pool, address tokenIn, address tokenOut, uint256 exactAmountIn, address sender, bytes userData) returns (uint256 amountCalculated)"
];

function parseBlockTag(raw) {
    if (!raw || raw === "latest") return "latest";
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return "latest";
    return n;
}

function fmt(amountBI, decimals) {
    return ethers.formatUnits(amountBI, decimals);
}

async function main() {
    const RPC_URL = process.env.RPC_URL || "https://still-frosty-county.quiknode.pro/ecd5b54a013b4aa1a28cca4148aa9a55a3164629"
    const ROUTER_ADDRESS = process.env.ROUTER_ADDRESS || "0xAE563E3f8219521950555F5962419C8919758Ea2";
    const POOL_ADDRESS = process.env.POOL_ADDRESS || "0x1ea5870f7c037930ce1d5d8d9317c670e89e13e3";
    const TOKEN_IN = (process.env.TOKEN_IN || "0x0bfc9d54fc184518a81162f8fb99c2eaca081202").toLowerCase();
    const TOKEN_OUT = (process.env.TOKEN_OUT || "0xae78736cd615f374d3085123a210448e74fc6393").toLowerCase();
    const AMOUNT_IN_HUMAN = process.env.AMOUNT_IN || "1000";
    const BLOCK_TAG = parseBlockTag(process.env.BLOCK_NUMBER || "latest");
    const SENDER = process.env.SENDER || "0x0000000000000000000000000000000000000001";

    if (!RPC_URL) throw new Error("Missing RPC_URL");
    if (!ROUTER_ADDRESS) throw new Error("Missing ROUTER_ADDRESS");
    if (!POOL_ADDRESS) throw new Error("Missing POOL_ADDRESS");
    if (!TOKEN_IN || !TOKEN_OUT) throw new Error("Missing TOKEN_IN/TOKEN_OUT");
    if (TOKEN_IN === TOKEN_OUT) throw new Error("TOKEN_IN and TOKEN_OUT must be different");

    const provider = new ethers.JsonRpcProvider(RPC_URL);

    const router = new ethers.Contract(ROUTER_ADDRESS, IRouterABI, provider);

    const tokenIn = new ethers.Contract(TOKEN_IN, IERC20MetadataABI, provider);
    const tokenOut = new ethers.Contract(TOKEN_OUT, IERC20MetadataABI, provider);

    const [symIn, decIn, symOut, decOut] = await Promise.all([
        tokenIn.symbol({ blockTag: BLOCK_TAG }),
        tokenIn.decimals({ blockTag: BLOCK_TAG }),
        tokenOut.symbol({ blockTag: BLOCK_TAG }),
        tokenOut.decimals({ blockTag: BLOCK_TAG }),
    ]);

    const amountInRaw = BigInt(ethers.parseUnits(AMOUNT_IN_HUMAN, decIn).toString());

    // userData usually "0x" for plain swap (no special hooks)
    const userData = "0x";

    // Note: query functions are not marked view in some deployments, but should be called as staticcall context;
    // ethers will still do eth_call for non-state-changing calls if not sending a tx.
    const out = await router.querySwapSingleTokenExactIn.staticCall(
        POOL_ADDRESS,
        TOKEN_IN,
        TOKEN_OUT,
        amountInRaw,
        SENDER,
        userData,
        { blockTag: BLOCK_TAG }
    );

    const amountOutRaw = BigInt(out.toString());

    console.log("--- Balancer v3 Router querySwapSingleTokenExactIn (EXACT_IN quote) ---");
    console.log(`router:    ${ROUTER_ADDRESS}`);
    console.log(`pool:      ${POOL_ADDRESS}`);
    console.log(`blockTag:  ${BLOCK_TAG}`);
    console.log("");
    console.log("Result:");
    console.log(`  tokenIn   = ${symIn} (${TOKEN_IN})`);
    console.log(`  amountIn  = ${fmt(amountInRaw, decIn)} ${symIn}`);
    console.log(`  tokenOut  = ${symOut} (${TOKEN_OUT})`);
    console.log(`  amountOut = ${fmt(amountOutRaw, decOut)} ${symOut}`);
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
