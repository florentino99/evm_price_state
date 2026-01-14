/**
 * Balancer V2 Stable/ComposableStable — find amountIn to move execution price by ~X%
 * (relative to a tiny baseline trade), using Vault.queryBatchSwap + binary search.
 *
 * Output (Uniswap-like):
 *   tokenIn, amountIn
 *   tokenOut, amountOut
 *
 * Notes:
 * - This measures price impact via EXECUTION price: price = amountIn / amountOut (in human units)
 * - Baseline price is computed from a tiny trade BASELINE_IN (default 1 unit of tokenIn)
 * - Works for Stable & ComposableStable because it relies on Vault.queryBatchSwap.
 * - Requires an archive RPC if you use historical BLOCK_NUMBER.
 */

require("dotenv").config({ quiet: true })

// Polyfills for older Node versions (pre-18)
if (typeof globalThis.AbortController === "undefined") {
    globalThis.AbortController = require("abort-controller")
}
if (typeof globalThis.fetch === "undefined") {
    const undici = require("undici")
    globalThis.fetch = undici.fetch
    globalThis.Headers = undici.Headers
    globalThis.Request = undici.Request
    globalThis.Response = undici.Response
}

const { ethers } = require("ethers")

const DEFAULT_VAULT =
    process.env.VAULT_ADDRESS || "0xBA12222222228d8Ba445958a75a0704d566BF2C8"

const IVaultABI = [
    "function queryBatchSwap(uint8 kind, tuple(bytes32 poolId, uint256 assetInIndex, uint256 assetOutIndex, uint256 amount, bytes userData)[] swaps, address[] assets, tuple(address sender, bool fromInternalBalance, address recipient, bool toInternalBalance) funds) view returns (int256[] assetDeltas)",
]

const IPoolMinimalABI = [
    "function getPoolId() view returns (bytes32)",
]

const IERC20MetadataABI = [
    "function symbol() view returns (string)",
    "function decimals() view returns (uint8)",
]

// -------- utils --------
function parseBlockTag(raw) {
    if (!raw || raw === "latest") return "latest"
    const n = Number(raw)
    if (!Number.isFinite(n) || n <= 0) return "latest"
    return n
}

function bi(x) {
    return BigInt(x.toString())
}

function fmt(amountBI, decimals) {
    return ethers.formatUnits(amountBI, decimals)
}

function parseUnitsSafe(human, decimals) {
    // human is string like "1.0"
    return BigInt(ethers.parseUnits(String(human), decimals).toString())
}

/**
 * Compute price = amountIn/amountOut in 1e18 fixed-point using BigInt,
 * taking token decimals into account.
 *
 * price(QUOTE/BASE) = (in_human) / (out_human)
 */
function price1e18(amountInRaw, decIn, amountOutRaw, decOut) {
    const ONE = 10n ** 18n
    // in_human = amountInRaw / 10^decIn
    // out_human = amountOutRaw / 10^decOut
    // price = (in_raw * 10^decOut) / (out_raw * 10^decIn)
    // scaled: price1e18 = price * 1e18
    const num = amountInRaw * (10n ** BigInt(decOut)) * ONE
    const den = amountOutRaw * (10n ** BigInt(decIn))
    return num / den
}

async function quoteGivenIn({
    vault,
    poolId,
    tokenIn,
    tokenOut,
    amountIn,
    blockTag,
}) {
    const SwapKind = { GIVEN_IN: 0 }

    const assets = [tokenIn, tokenOut]
    const swaps = [
        {
            poolId,
            assetInIndex: 0,
            assetOutIndex: 1,
            amount: amountIn,
            userData: "0x",
        },
    ]
    const funds = {
        sender: ethers.ZeroAddress,
        fromInternalBalance: false,
        recipient: ethers.ZeroAddress,
        toInternalBalance: false,
    }

    const deltas = await vault.queryBatchSwap(
        SwapKind.GIVEN_IN,
        swaps,
        assets,
        funds,
        { blockTag }
    )

    const deltaIn = bi(deltas[0])
    const deltaOut = bi(deltas[1])
    if (deltaIn <= 0n || deltaOut >= 0n) {
        throw new Error(`Unexpected deltas: in=${deltaIn} out=${deltaOut}`)
    }

    return {
        amountIn: deltaIn,       // positive
        amountOut: -deltaOut,    // make positive
    }
}

async function main() {
    // ---- env ----
    const RPC_URL = process.env.RPC_URL || "https://still-frosty-county.quiknode.pro/ecd5b54a013b4aa1a28cca4148aa9a55a3164629"
    const POOL_ADDRESS = process.env.POOL_ADDRESS  || "0x6e6bb18449fcf15b79efa2cfa70acf7593088029"
    const TOKEN_IN = (process.env.TOKEN_IN || "0x2791bca1f2de4661ed88a30c99a7a9449aa84174").toLowerCase()
    const TOKEN_OUT = (process.env.TOKEN_OUT || "0x8f3cf7ad2900032199112919188a59253e6d14d2").toLowerCase()

    const BLOCK_TAG = parseBlockTag(process.env.BLOCK_NUMBER || "latest")
    const MOVE_PCT = Number(process.env.MOVE_PCT || "1") // e.g. 1 => 1%
    const DIRECTION = String(process.env.DIRECTION || "up").toLowerCase() // up|down

    // baseline tiny trade (human units of tokenIn)
    const BASELINE_IN_HUMAN = process.env.BASELINE_IN || "1"

    // optional bounds (human units of tokenIn)
    const HIGH_INIT_HUMAN = process.env.HIGH_INIT || "1000"
    const MAX_HIGH_HUMAN = process.env.MAX_HIGH || "1000000000" // 1e9

    if (!RPC_URL) throw new Error("Missing RPC_URL")
    if (!POOL_ADDRESS) throw new Error("Missing POOL_ADDRESS")
    if (!TOKEN_IN || !TOKEN_OUT) throw new Error("Set TOKEN_IN and TOKEN_OUT")
    if (!(MOVE_PCT > 0)) throw new Error("MOVE_PCT must be > 0")
    if (!["up", "down"].includes(DIRECTION)) throw new Error('DIRECTION must be "up" or "down"')

    const provider = new ethers.JsonRpcProvider(RPC_URL)
    const vault = new ethers.Contract(DEFAULT_VAULT, IVaultABI, provider)
    const pool = new ethers.Contract(POOL_ADDRESS, IPoolMinimalABI, provider)

    const poolId = await pool.getPoolId({ blockTag: BLOCK_TAG })

    // token metadata
    const tIn = new ethers.Contract(TOKEN_IN, IERC20MetadataABI, provider)
    const tOut = new ethers.Contract(TOKEN_OUT, IERC20MetadataABI, provider)

    const [[symIn, decIn], [symOut, decOut]] = await Promise.all([
        Promise.all([tIn.symbol({ blockTag: BLOCK_TAG }), tIn.decimals({ blockTag: BLOCK_TAG })]),
        Promise.all([tOut.symbol({ blockTag: BLOCK_TAG }), tOut.decimals({ blockTag: BLOCK_TAG })]),
    ])

    const baselineIn = parseUnitsSafe(BASELINE_IN_HUMAN, decIn)
    const baselineQuote = await quoteGivenIn({
        vault,
        poolId,
        tokenIn: TOKEN_IN,
        tokenOut: TOKEN_OUT,
        amountIn: baselineIn,
        blockTag: BLOCK_TAG,
    })

    const p0 = price1e18(baselineQuote.amountIn, decIn, baselineQuote.amountOut, decOut) // 1e18

    // target factor r
    // if DIRECTION=up => want price increase (quote/base higher): p >= p0 * 1.01
    // if down => p <= p0 * 0.99
    const rNum = BigInt(Math.round((1 + (DIRECTION === "up" ? MOVE_PCT : -MOVE_PCT) / 100) * 1_000_000))
    const rDen = 1_000_000n
    if (rNum <= 0n) throw new Error("Invalid target ratio (check MOVE_PCT)")

    function meetsTarget(p) {
        // compare p ? p0 * rNum/rDen
        const target = (p0 * rNum) / rDen
        return DIRECTION === "up" ? (p >= target) : (p <= target)
    }

    // ---- Find a high bound by doubling ----
    let low = 0n
    let high = parseUnitsSafe(HIGH_INIT_HUMAN, decIn)
    const maxHigh = parseUnitsSafe(MAX_HIGH_HUMAN, decIn)

    let highQuote = null
    for (let i = 0; i < 40; i++) {
        const q = await quoteGivenIn({
            vault,
            poolId,
            tokenIn: TOKEN_IN,
            tokenOut: TOKEN_OUT,
            amountIn: high,
            blockTag: BLOCK_TAG,
        })
        const p = price1e18(q.amountIn, decIn, q.amountOut, decOut)
        highQuote = { ...q, p }

        if (meetsTarget(p)) break
        if (high >= maxHigh) break
        high = high * 2n
        if (high > maxHigh) high = maxHigh
    }

    if (!highQuote) throw new Error("Failed to get high quote")
    if (!meetsTarget(highQuote.p)) {
        throw new Error(
            `Could not reach target within bounds. Try increasing MAX_HIGH or MOVE_PCT smaller.\n` +
            `baseline price(1e18)=${p0.toString()} high price(1e18)=${highQuote.p.toString()}`
        )
    }

    // ---- Binary search ----
    let best = { amountIn: highQuote.amountIn, amountOut: highQuote.amountOut, p: highQuote.p }
    for (let iter = 0; iter < 50; iter++) {
        const mid = (low + high) / 2n
        if (mid === 0n) { low = mid; continue }

        const q = await quoteGivenIn({
            vault,
            poolId,
            tokenIn: TOKEN_IN,
            tokenOut: TOKEN_OUT,
            amountIn: mid,
            blockTag: BLOCK_TAG,
        })
        const p = price1e18(q.amountIn, decIn, q.amountOut, decOut)

        if (meetsTarget(p)) {
            best = { amountIn: q.amountIn, amountOut: q.amountOut, p }
            high = mid
        } else {
            low = mid
        }
    }

    // ---- Print ----
    const p0Human = Number(p0) / 1e18
    const pHuman = Number(best.p) / 1e18
    const impactPct = ((pHuman / p0Human) - 1) * 100

    console.log("--- Balancer V2 Stable/ComposableStable (via Vault.queryBatchSwap) ---")
    console.log(`vault:     ${DEFAULT_VAULT}`)
    console.log(`pool:      ${POOL_ADDRESS}`)
    console.log(`poolId:    ${poolId}`)
    console.log(`blockTag:  ${BLOCK_TAG}`)
    console.log(`tokenIn:   ${symIn} (${TOKEN_IN}) dec=${decIn}`)
    console.log(`tokenOut:  ${symOut} (${TOKEN_OUT}) dec=${decOut}`)

    console.log("\n--- Baseline (tiny trade) ---")
    console.log(`baselineIn:  ${BASELINE_IN_HUMAN} ${symIn}`)
    console.log(`baselineOut: ${fmt(baselineQuote.amountOut, decOut)} ${symOut}`)
    console.log(`baselinePx (in/out): ~${p0Human} ${symIn}/${symOut}`)

    console.log("\n--- Result (Uniswap-like) ---")
    console.log(`Target: execution price ${DIRECTION} ~${MOVE_PCT}% vs baseline`)
    console.log(`tokenIn  ≈ ${fmt(best.amountIn, decIn)} ${symIn}`)
    console.log(`tokenOut ≈ ${fmt(best.amountOut, decOut)} ${symOut}`)
    console.log(`execPx (in/out): ~${pHuman} ${symIn}/${symOut}  (impact ~${impactPct.toFixed(4)}%)`)

    console.log("\nNotes:")
    console.log("- This uses execution price from queryBatchSwap quotes (no on-chain state change).")
    console.log("- For historical blocks, your RPC must support archive state.")
}

main().catch((e) => {
    console.error(e)
    process.exit(1)
})
