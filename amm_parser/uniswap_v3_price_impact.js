/**
 * price_impact_at_block.cjs
 *
 * Estimate how much tokenIn is needed to move Uniswap V3 price by X%
 * at a specific block (blockTag), using on-chain slot0() + liquidity().
 *
 * Price definition in Uniswap V3 pool:
 *   price = token1/token0
 *
 * Direction:
 *   - up   : increase token1/token0 by ~X% (swap token1 in, token0 out)
 *   - down : decrease token1/token0 by ~X% (swap token0 in, token1 out)
 *
 * IMPORTANT:
 * - This is "no tick-cross simulation": assumes the move does NOT cross initialized ticks.
 * - If it crosses ticks, active liquidity changes -> the real required amount differs.
 */

require("dotenv").config({ quiet: true })

// ---- Polyfills for older Node versions (pre-18) ----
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
const { TickMath } = require("@uniswap/v3-sdk")

const IUniswapV3PoolABI = [
    "function slot0() view returns (uint160 sqrtPriceX96, int24 tick, uint16, uint16, uint16, uint8, bool)",
    "function liquidity() view returns (uint128)",
    "function fee() view returns (uint24)",
    "function token0() view returns (address)",
    "function token1() view returns (address)",
]

const IERC20MetadataABI = [
    "function symbol() view returns (string)",
    "function decimals() view returns (uint8)",
]

const Q96 = 2n ** 96n

function mulDiv(a, b, den) {
    return (a * b) / den
}

// amount1Delta = L * (sqrtB - sqrtA) / Q96
function getAmount1Delta(L, sqrtA, sqrtB) {
    const diff = sqrtB - sqrtA
    return mulDiv(L, diff, Q96)
}

// amount0Delta = L * (sqrtB - sqrtA) * Q96 / (sqrtB * sqrtA)
function getAmount0Delta(L, sqrtA, sqrtB) {
    const diff = sqrtB - sqrtA
    return mulDiv(L * diff, Q96, sqrtB * sqrtA)
}

function fmt(amountBI, decimals) {
    return ethers.formatUnits(amountBI, decimals)
}

function parseBlockTag(raw) {
    if (!raw) return "latest"
    const n = Number(raw)
    if (!Number.isFinite(n) || n <= 0) return "latest"
    return n
}

async function main() {
    const RPC_URL = process.env.RPC_URL || "https://still-frosty-county.quiknode.pro/ecd5b54a013b4aa1a28cca4148aa9a55a3164629"
    const POOL = process.env.POOL_ADDRESS || "0x4e68Ccd3E89f51C3074ca5072bbAC773960dFa36"

    // % move (default 1%)
    const MOVE_PCT = Number(process.env.MOVE_PCT || "1")

    // up|down (default up)
    const DIR = String(process.env.DIRECTION || "down").toLowerCase()

    // block number or "latest"
    const BLOCK_TAG = parseBlockTag(process.env.BLOCK_NUMBER)

    if (!RPC_URL || !POOL) {
        console.error("Missing RPC_URL or POOL_ADDRESS in .env")
        process.exit(1)
    }
    if (!(MOVE_PCT > 0)) {
        console.error("MOVE_PCT must be > 0")
        process.exit(1)
    }
    if (DIR !== "up" && DIR !== "down") {
        console.error('DIRECTION must be "up" or "down"')
        process.exit(1)
    }

    const provider = new ethers.JsonRpcProvider(RPC_URL)
    const pool = new ethers.Contract(POOL, IUniswapV3PoolABI, provider)

    // Read pool state at blockTag
    const [token0Addr, token1Addr, feePpmRaw, slot0, L128] = await Promise.all([
        pool.token0({ blockTag: BLOCK_TAG }),
        pool.token1({ blockTag: BLOCK_TAG }),
        pool.fee({ blockTag: BLOCK_TAG }),
        pool.slot0({ blockTag: BLOCK_TAG }),
        pool.liquidity({ blockTag: BLOCK_TAG }),
    ])

    const token0 = new ethers.Contract(token0Addr, IERC20MetadataABI, provider)
    const token1 = new ethers.Contract(token1Addr, IERC20MetadataABI, provider)

    // Symbols/decimals (you can also pass blockTag; usually stable)
    const [sym0, dec0, sym1, dec1] = await Promise.all([
        token0.symbol({ blockTag: BLOCK_TAG }),
        token0.decimals({ blockTag: BLOCK_TAG }),
        token1.symbol({ blockTag: BLOCK_TAG }),
        token1.decimals({ blockTag: BLOCK_TAG }),
    ])

    const sqrtP0 = BigInt(slot0.sqrtPriceX96.toString())
    const tick0 = Number(slot0.tick)
    const L = BigInt(L128.toString())
    const feePpm = Number(feePpmRaw)

    // Convert % move to tick delta (approx): price = 1.0001^tick
    const pct = MOVE_PCT / 100
    const tickDelta = Math.log(1 + pct) / Math.log(1.0001)
    const signed = DIR === "up" ? +1 : -1
    const targetTick = tick0 + signed * Math.round(tickDelta)

    // Target sqrtPriceX96 for target tick
    const sqrtP1_JSBI = TickMath.getSqrtRatioAtTick(targetTick)
    const sqrtP1 = BigInt(sqrtP1_JSBI.toString())

    const sqrtA = sqrtP0 < sqrtP1 ? sqrtP0 : sqrtP1
    const sqrtB = sqrtP0 < sqrtP1 ? sqrtP1 : sqrtP0

    // Deltas across [sqrtA, sqrtB]
    const amount0Delta = getAmount0Delta(L, sqrtA, sqrtB)
    const amount1Delta = getAmount1Delta(L, sqrtA, sqrtB)

    // Interpret by direction (price = token1/token0):
    // UP: token1 in, token0 out
    // DOWN: token0 in, token1 out
    let tokenInSym, tokenOutSym
    let amountInPool, amountOutPool
    let inDecimals, outDecimals

    if (DIR === "up") {
        tokenInSym = sym1
        tokenOutSym = sym0
        amountInPool = amount1Delta
        amountOutPool = amount0Delta
        inDecimals = dec1
        outDecimals = dec0
    } else {
        tokenInSym = sym0
        tokenOutSym = sym1
        amountInPool = amount0Delta
        amountOutPool = amount1Delta
        inDecimals = dec0
        outDecimals = dec1
    }

    // Fee-adjust (approx): amountIn_user ≈ amountIn_pool / (1 - fee)
    // ppm math with ceil:
    const denom = 1_000_000n - BigInt(feePpm)
    const amountInUser = (amountInPool * 1_000_000n + (denom - 1n)) / denom

    console.log("--- Pool (at blockTag) ---")
    console.log(`blockTag: ${BLOCK_TAG}`)
    console.log(`pool:     ${POOL}`)
    console.log(`token0:   ${sym0} (${token0Addr}) decimals=${dec0}`)
    console.log(`token1:   ${sym1} (${token1Addr}) decimals=${dec1}`)
    console.log(`fee:      ${feePpm} ppm (= ${(feePpm / 1_000_000) * 100}%)`)
    console.log(`tick0:    ${tick0}`)
    console.log(`targetTick: ${targetTick}  (~${MOVE_PCT}% ${DIR} on token1/token0)`)
    console.log(`L(active): ${L.toString()}`)

    console.log("\n--- Estimate (no tick-cross simulation) ---")
    console.log(`To move price (token1/token0) by ~${MOVE_PCT}% ${DIR}:`)
    console.log(`  tokenIn  ≈ ${fmt(amountInUser, inDecimals)} ${tokenInSym} (fee-adjusted approx)`)
    console.log(`  tokenOut ≈ ${fmt(amountOutPool, outDecimals)} ${tokenOutSym}`)

    console.log("\nNotes:")
    console.log("- Uses slot0() + liquidity() at the given blockTag.")
    console.log("- Assumes NO initialized tick crossing; crossing ticks changes liquidity and the true amount.")
    console.log('- "up" means token1/token0 increases; with token0=WETH token1=USDT then "up" => WETH price in USDT goes up.')
}


main().catch((e) => {
    console.error(e)
    process.exit(1)
})