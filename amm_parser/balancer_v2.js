/**
 * Balancer V2 Weighted Pool (2 tokens) — amount needed to move spot price by X% at a given block.
 *
 * Output style like Uniswap:
 *   tokenIn, amountIn
 *   tokenOut, amountOut
 *
 * We compute amountInUser via spot-price shift approximation, then quote amountOut via Vault.queryBatchSwap
 * to get exact deltas under Balancer contracts at the given block.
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
    "function getPoolTokens(bytes32 poolId) view returns (address[] tokens, uint256[] balances, uint256 lastChangeBlock)",
    "function queryBatchSwap(uint8 kind, tuple(bytes32 poolId, uint256 assetInIndex, uint256 assetOutIndex, uint256 amount, bytes userData)[] swaps, address[] assets, tuple(address sender, bool fromInternalBalance, address recipient, bool toInternalBalance) funds) view returns (int256[] assetDeltas)",
]

const IWeightedPoolABI = [
    "function getPoolId() view returns (bytes32)",
    "function getNormalizedWeights() view returns (uint256[])", // 1e18 fixed, sum = 1e18
    "function getSwapFeePercentage() view returns (uint256)",   // 1e18 fixed (e.g. 0.003e18)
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

function fmt(amountBI, decimals) {
    return ethers.formatUnits(amountBI, decimals)
}

function toBigInt(x) {
    return BigInt(x.toString())
}

// amountIn_user = ceil(amountIn_effective * 1e18 / (1e18 - fee1e18))
function applyFeeUp(amountEffective, fee1e18) {
    const ONE = 10n ** 18n
    const denom = ONE - fee1e18
    return (amountEffective * ONE + (denom - 1n)) / denom
}

// factorScaled = round( r^wout * 1e18 )
function powFactorScaled(r, wout1e18) {
    const wout = Number(wout1e18) / 1e18
    const factor = Math.pow(r, wout)
    return BigInt(Math.round(factor * 1e18))
}

async function main() {
    const RPC_URL =
        process.env.RPC_URL ||
        "https://still-frosty-county.quiknode.pro/ecd5b54a013b4aa1a28cca4148aa9a55a3164629"
    const POOL_ADDRESS =
        process.env.POOL_ADDRESS || "0x39eb558131e5ebeb9f76a6cbf6898f6e6dce5e4e"
    const POOL_ID_ENV = process.env.POOL_ID // optional
    const BLOCK_TAG = parseBlockTag(process.env.BLOCK_NUMBER || 23988440)
    const MOVE_PCT = Number(process.env.MOVE_PCT || "1")
    const DIRECTION = String(process.env.DIRECTION || "up").toLowerCase() // up|down
    const TOKEN_IN = process.env.TOKEN_IN // optional
    const TOKEN_OUT = process.env.TOKEN_OUT // optional

    if (!RPC_URL) {
        console.error("Missing RPC_URL in .env")
        process.exit(1)
    }
    if (!POOL_ADDRESS && !POOL_ID_ENV) {
        console.error("Provide POOL_ADDRESS (recommended) or POOL_ID in .env")
        process.exit(1)
    }
    if (!(MOVE_PCT > 0)) {
        console.error("MOVE_PCT must be > 0")
        process.exit(1)
    }
    if (!["up", "down"].includes(DIRECTION)) {
        console.error('DIRECTION must be "up" or "down"')
        process.exit(1)
    }

    const provider = new ethers.JsonRpcProvider(RPC_URL)
    const vault = new ethers.Contract(DEFAULT_VAULT, IVaultABI, provider)

    // Resolve poolId
    let poolId = POOL_ID_ENV
    let pool
    if (!poolId) {
        pool = new ethers.Contract(POOL_ADDRESS, IWeightedPoolABI, provider)
        poolId = await pool.getPoolId({ blockTag: BLOCK_TAG })
    } else {
        if (POOL_ADDRESS) pool = new ethers.Contract(POOL_ADDRESS, IWeightedPoolABI, provider)
    }

    // Read tokens + balances from Vault at block
    const poolTokens = await vault.getPoolTokens(poolId, { blockTag: BLOCK_TAG })
    const tokens = poolTokens.tokens.map((a) => a.toLowerCase())
    const balances = poolTokens.balances.map(toBigInt)

    // Read weights + fee from pool
    if (!pool) {
        console.error("POOL_ADDRESS is needed to read weights/fee for WeightedPool.")
        process.exit(1)
    }
    const [weightsRaw, feeRaw] = await Promise.all([
        pool.getNormalizedWeights({ blockTag: BLOCK_TAG }),
        pool.getSwapFeePercentage({ blockTag: BLOCK_TAG }),
    ])
    const weights = weightsRaw.map(toBigInt)
    const fee1e18 = toBigInt(feeRaw)

    // Choose tokenIn/tokenOut
    if (tokens.length !== 2 && (!TOKEN_IN || !TOKEN_OUT)) {
        console.error("Pool has >2 tokens. Please set TOKEN_IN and TOKEN_OUT addresses in .env")
        process.exit(1)
    }

    const tokenInAddr = (TOKEN_IN ? TOKEN_IN : (DIRECTION === "up" ? tokens[1] : tokens[0])).toLowerCase()
    const tokenOutAddr = (TOKEN_OUT ? TOKEN_OUT : (DIRECTION === "up" ? tokens[0] : tokens[1])).toLowerCase()

    const iIn = tokens.indexOf(tokenInAddr)
    const iOut = tokens.indexOf(tokenOutAddr)
    if (iIn < 0 || iOut < 0 || iIn === iOut) {
        console.error("TOKEN_IN/TOKEN_OUT not found in pool tokens (or identical). Check addresses.")
        process.exit(1)
    }

    const Bin = balances[iIn]
    const Bout = balances[iOut]
    const win = weights[iIn]
    const wout = weights[iOut]

    // Spot (display only)
    const BinF = Number(ethers.formatUnits(Bin, 18))
    const BoutF = Number(ethers.formatUnits(Bout, 18))
    const winF = Number(win) / 1e18
    const woutF = Number(wout) / 1e18
    const spotNoFeeApprox = (BinF / winF) / (BoutF / woutF)

    // Target factor r
    const r = DIRECTION === "up" ? (1 + MOVE_PCT / 100) : (1 - MOVE_PCT / 100)
    if (r <= 0) {
        console.error("Invalid r (check MOVE_PCT for down direction).")
        process.exit(1)
    }

    // Bin' = Bin * r^(wout)
    const factorScaled = powFactorScaled(r, wout)
    const ONE = 10n ** 18n
    const BinTarget = (Bin * factorScaled) / ONE

    const amountEffective = BinTarget > Bin ? (BinTarget - Bin) : 0n
    const amountInUser = applyFeeUp(amountEffective, fee1e18)

    // Token metadata
    const tIn = new ethers.Contract(tokenInAddr, IERC20MetadataABI, provider)
    const tOut = new ethers.Contract(tokenOutAddr, IERC20MetadataABI, provider)
    const [symIn, decIn, symOut, decOut] = await Promise.all([
        tIn.symbol({ blockTag: BLOCK_TAG }),
        tIn.decimals({ blockTag: BLOCK_TAG }),
        tOut.symbol({ blockTag: BLOCK_TAG }),
        tOut.decimals({ blockTag: BLOCK_TAG }),
    ])

    // --- Quote amountOut via Vault.queryBatchSwap (exact per Balancer contracts) ---
    const SwapKind = { GIVEN_IN: 0 } // 0=GIVEN_IN
    const assets = [tokenInAddr, tokenOutAddr] // indices 0 and 1
    const swaps = [{
        poolId,
        assetInIndex: 0,
        assetOutIndex: 1,
        amount: amountInUser,
        userData: "0x",
    }]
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
        { blockTag: BLOCK_TAG }
    )

    // deltas[0] > 0 (tokenIn to Vault), deltas[1] < 0 (tokenOut from Vault)
    const deltaIn = BigInt(deltas[0].toString())
    const deltaOut = BigInt(deltas[1].toString())
    const amountOut = -deltaOut

    console.log("--- Balancer V2 Weighted Pool (at blockTag) ---")
    console.log(`vault:      ${DEFAULT_VAULT}`)
    console.log(`pool:       ${POOL_ADDRESS || "(pool addr not provided)"}`)
    console.log(`poolId:     ${poolId}`)
    console.log(`blockTag:   ${BLOCK_TAG}`)
    console.log(`tokenIn:    ${symIn} (${tokenInAddr})  weight=${Number(win) / 1e18}`)
    console.log(`tokenOut:   ${symOut} (${tokenOutAddr}) weight=${Number(wout) / 1e18}`)
    console.log(`fee:        ${Number(fee1e18) / 1e18} (fraction)`)
    console.log(`spot(no-fee) approx (in->out): ${spotNoFeeApprox}`)

    console.log("\n--- Estimate (target spot move) ---")
    console.log(`Target: move spot price (in->out) by ~${MOVE_PCT}% ${DIRECTION}`)
    console.log(`  amountIn (user)      ≈ ${fmt(amountInUser, decIn)} ${symIn}`)
    console.log(`  amountIn (effective) ≈ ${fmt(amountEffective, decIn)} ${symIn} (after fee)`)

    console.log("\n--- Quote (like Uniswap output) ---")
    console.log(`To move price by ~${MOVE_PCT}% ${DIRECTION}:`)
    console.log(`  tokenIn  ≈ ${fmt(deltaIn, decIn)} ${symIn}`)
    console.log(`  tokenOut ≈ ${fmt(amountOut, decOut)} ${symOut}`)

    console.log("\nNotes:")
    console.log("- amountIn is derived from spot-price shift approximation for 2-token WeightedPool.")
    console.log("- tokenOut is quoted exactly via Vault.queryBatchSwap at the same blockTag (handles rounding/fee/scaling).")
    console.log("- For Stable/ComposableStable pools, you should not use the spot-shift formula; but queryBatchSwap quoting still works.")
}

main().catch((e) => {
    console.error(e)
    process.exit(1)
})
