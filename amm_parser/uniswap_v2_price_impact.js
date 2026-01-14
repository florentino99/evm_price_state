/**
 * Uniswap V2 depth for a given direction (TOKEN_IN -> TOKEN_OUT).
 *
 * Definition (practical):
 * - spotPrice(out/in) is approximated by a tiny trade epsilon:
 *     spot ≈ out(eps) / eps
 * - executionPrice(out/in) for a trade size dx is:
 *     exec ≈ out(dx) / dx
 * - priceImpact = (spot - exec) / spot
 * - We solve dx such that priceImpact ≈ MOVE_PCT%
 *
 * Works for any pair direction without base/quote.
 * Uses exact Uniswap V2 outGivenIn formula (fee-on-input) + binary search.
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

const IUniswapV2PairABI = [
    "function token0() view returns (address)",
    "function token1() view returns (address)",
    "function getReserves() view returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast)",
]

const IERC20MetadataABI = [
    "function symbol() view returns (string)",
    "function decimals() view returns (uint8)",
]

function parseBlockTag(raw) {
    if (!raw || raw === "latest") return "latest"
    const n = Number(raw)
    if (!Number.isFinite(n) || n <= 0) return "latest"
    return n
}

function bi(x) {
    return BigInt(x.toString())
}

function fmt(x, dec) {
    return ethers.formatUnits(x, dec)
}

// Uniswap V2 amountOut given amountIn with fee-on-input.
// feePpm=3000 => 0.3%
// amountInWithFee = amountIn * (1e6 - feePpm)
// out = (amountInWithFee * reserveOut) / (reserveIn*1e6 + amountInWithFee)
function getAmountOut(amountIn, reserveIn, reserveOut, feePpm) {
    const ONE = 1_000_000n
    const fee = BigInt(feePpm)
    const amountInWithFee = amountIn * (ONE - fee)
    const numerator = amountInWithFee * reserveOut
    const denominator = reserveIn * ONE + amountInWithFee
    return numerator / denominator
}

// price(out/in) in 1e18 fixed, with decimals adjustment
function price1e18(amountOutRaw, decOut, amountInRaw, decIn) {
    const ONE = 10n ** 18n
    const num = amountOutRaw * (10n ** BigInt(decIn)) * ONE
    const den = amountInRaw * (10n ** BigInt(decOut))
    return num / den
}

async function main() {
    const RPC_URL = process.env.RPC_URL
    const PAIR_ADDRESS = (process.env.PAIR_ADDRESS || "").toLowerCase()
    const TOKEN_IN = (process.env.TOKEN_IN || "").toLowerCase()
    const TOKEN_OUT = (process.env.TOKEN_OUT || "").toLowerCase()

    const BLOCK_TAG = parseBlockTag(process.env.BLOCK_NUMBER || "latest")
    const MOVE_PCT = Number(process.env.MOVE_PCT || "1") // target impact %
    const FEE_PPM = Number(process.env.FEE_PPM || "3000")

    // epsilon for spot estimation: human units of tokenIn
    const EPS_HUMAN = process.env.EPS || "0.000001"

    if (!RPC_URL) throw new Error("Missing RPC_URL")
    if (!PAIR_ADDRESS) throw new Error("Missing PAIR_ADDRESS")
    if (!TOKEN_IN || !TOKEN_OUT) throw new Error("Missing TOKEN_IN/TOKEN_OUT")
    if (!(MOVE_PCT > 0)) throw new Error("MOVE_PCT must be > 0")

    const provider = new ethers.JsonRpcProvider(RPC_URL)
    const pair = new ethers.Contract(PAIR_ADDRESS, IUniswapV2PairABI, provider)

    const [t0, t1] = await Promise.all([
        pair.token0({ blockTag: BLOCK_TAG }),
        pair.token1({ blockTag: BLOCK_TAG }),
    ])

    const token0 = t0.toLowerCase()
    const token1 = t1.toLowerCase()

    if (![token0, token1].includes(TOKEN_IN) || ![token0, token1].includes(TOKEN_OUT) || TOKEN_IN === TOKEN_OUT) {
        throw new Error("TOKEN_IN and TOKEN_OUT must be the two tokens of the PAIR and different.")
    }

    const [r0, r1] = await pair.getReserves({ blockTag: BLOCK_TAG })
    const reserve0 = bi(r0)
    const reserve1 = bi(r1)

    const tokenInIs0 = TOKEN_IN === token0
    const reserveIn = tokenInIs0 ? reserve0 : reserve1
    const reserveOut = tokenInIs0 ? reserve1 : reserve0

    const ercIn = new ethers.Contract(TOKEN_IN, IERC20MetadataABI, provider)
    const ercOut = new ethers.Contract(TOKEN_OUT, IERC20MetadataABI, provider)
    const [[symIn, decIn], [symOut, decOut]] = await Promise.all([
        Promise.all([ercIn.symbol({ blockTag: BLOCK_TAG }), ercIn.decimals({ blockTag: BLOCK_TAG })]),
        Promise.all([ercOut.symbol({ blockTag: BLOCK_TAG }), ercOut.decimals({ blockTag: BLOCK_TAG })]),
    ])

    const epsIn = bi(ethers.parseUnits(EPS_HUMAN, decIn))
    if (epsIn <= 0n) throw new Error("EPS too small for tokenIn decimals; increase EPS")

    const epsOut = getAmountOut(epsIn, reserveIn, reserveOut, FEE_PPM)
    const spotP = price1e18(epsOut, decOut, epsIn, decIn) // out per in, 1e18

    // target exec price = spot * (1 - MOVE_PCT%)
    const targetP = spotP * BigInt(Math.round((1 - MOVE_PCT / 100) * 1_000_000)) / 1_000_000n
    if (targetP <= 0n) throw new Error("Invalid targetP; check MOVE_PCT")

    function meetsTarget(execP) {
        // We want execP <= targetP (worse price by MOVE_PCT)
        return execP <= targetP
    }

    function execPriceFor(amountIn) {
        const out = getAmountOut(amountIn, reserveIn, reserveOut, FEE_PPM)
        const p = price1e18(out, decOut, amountIn, decIn)
        return { out, p }
    }

    // Find hi bound by doubling
    let lo = 0n
    let hi = epsIn * 10n
    const MAX_HI = reserveIn / 2n // safety: don't eat more than half reserveIn
    let hiRes = execPriceFor(hi)

    for (let i = 0; i < 60; i++) {
        if (meetsTarget(hiRes.p)) break
        if (hi >= MAX_HI) break
        hi *= 2n
        if (hi > MAX_HI) hi = MAX_HI
        hiRes = execPriceFor(hi)
    }

    if (!meetsTarget(hiRes.p)) {
        console.log("--- Uniswap V2 Depth (TOKEN_IN -> TOKEN_OUT) ---")
        console.log(`pair:      ${PAIR_ADDRESS}`)
        console.log(`blockTag:  ${BLOCK_TAG}`)
        console.log(`tokenIn:   ${symIn} (${TOKEN_IN})`)
        console.log(`tokenOut:  ${symOut} (${TOKEN_OUT})`)
        console.log(`fee:       ${FEE_PPM} ppm (${FEE_PPM / 10000}%)`)
        console.log("")
        console.log(`spot(out/in) ≈ ${Number(spotP) / 1e18}`)
        console.log(`target exec  ≈ ${Number(targetP) / 1e18}  (-${MOVE_PCT}%)`)
        console.log("")
        console.log("Could not reach target within bounds (pool too deep or MOVE_PCT too large).")
        console.log("Try smaller MOVE_PCT, larger EPS, or remove MAX_HI cap (not recommended).")
        return
    }

    // Binary search minimal amountIn meeting target
    let best = { amountIn: hi, amountOut: hiRes.out, p: hiRes.p }
    for (let iter = 0; iter < 60; iter++) {
        const mid = (lo + hi) / 2n
        if (mid === lo) break
        if (mid === 0n) { lo = mid; continue }

        const r = execPriceFor(mid)
        if (meetsTarget(r.p)) {
            best = { amountIn: mid, amountOut: r.out, p: r.p }
            hi = mid
        } else {
            lo = mid
        }
    }

    const spotHuman = Number(spotP) / 1e18
    const execHuman = Number(best.p) / 1e18
    const impactPct = ((spotHuman - execHuman) / spotHuman) * 100

    console.log("--- Uniswap V2 Depth (TOKEN_IN -> TOKEN_OUT) ---")
    console.log(`pair:      ${PAIR_ADDRESS}`)
    console.log(`blockTag:  ${BLOCK_TAG}`)
    console.log(`tokenIn:   ${symIn} (${TOKEN_IN})  reserveIn=${fmt(reserveIn, decIn)}`)
    console.log(`tokenOut:  ${symOut} (${TOKEN_OUT}) reserveOut=${fmt(reserveOut, decOut)}`)
    console.log(`fee:       ${FEE_PPM} ppm (${FEE_PPM / 10000}%)`)

    console.log("\n--- Spot (approx via epsilon) ---")
    console.log(`epsilonIn:  ${fmt(epsIn, decIn)} ${symIn}`)
    console.log(`epsilonOut: ${fmt(epsOut, decOut)} ${symOut}`)
    console.log(`spot(out/in): ~${spotHuman}`)

    console.log("\n--- Depth result ---")
    console.log(`Target: execution price worse by ~${MOVE_PCT}% (out/in down)`)
    console.log(`tokenIn  ≈ ${fmt(best.amountIn, decIn)} ${symIn}`)
    console.log(`tokenOut ≈ ${fmt(best.amountOut, decOut)} ${symOut}`)
    console.log(`exec(out/in): ~${execHuman}  (impact ~${impactPct.toFixed(4)}%)`)
}

main().catch((e) => {
    console.error(e)
    process.exit(1)
})
