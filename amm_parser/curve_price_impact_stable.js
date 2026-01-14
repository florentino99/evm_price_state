/**
 * Curve StableSwap (Factory NG) — find amountIn needed to reach ~X% price impact (execution vs spot)
 * for a specific pool and i/j direction.
 *
 * Pool (Ethereum): 0x7E19F0253A564e026C63eeAA9338d6DBddeF3b09
 * Direction: i=0 -> j=1
 *
 * Fix: robust spot estimation by increasing epsilon until get_dy > 0 (avoids rounding-to-zero).
 *
 * Env:
 *  RPC_URL=...
 *  BLOCK_NUMBER=latest or integer
 *  MOVE_PCT=1  (target price impact %)
 */

require("dotenv").config({ quiet: true });
const { ethers } = require("ethers");

const POOL_ADDRESS = "0x7E19F0253A564e026C63eeAA9338d6DBddeF3b09";
const I = 0; // tokenIn index
const J = 1; // tokenOut index

const ICurvePoolABI = [
    "function get_dy(int128 i, int128 j, uint256 dx) view returns (uint256)",
    "function coins(uint256 index) view returns (address)",
];

const IERC20MetadataABI = [
    "function symbol() view returns (string)",
    "function decimals() view returns (uint8)",
];

function parseBlockTag(raw) {
    if (!raw || raw === "latest") return "latest";
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return "latest";
    return n;
}

function fmt(amountBI, decimalsNumber) {
    return ethers.formatUnits(amountBI, decimalsNumber);
}

function bnMax(a, b) {
    return a > b ? a : b;
}

/**
 * Compute price = (out / in) normalized to 1e18 fixed, with decimals.
 * price1e18 = (outRaw / 10^decOut) / (inRaw / 10^decIn) * 1e18
 */
function priceOutPerIn1e18(inRaw, decIn, outRaw, decOut) {
    const ONE = 10n ** 18n;
    const num = outRaw * (10n ** BigInt(decIn)) * ONE;
    const den = inRaw * (10n ** BigInt(decOut));
    return den === 0n ? 0n : (num / den);
}

async function main() {
    const RPC_URL = process.env.RPC_URL || "https://still-frosty-county.quiknode.pro/ecd5b54a013b4aa1a28cca4148aa9a55a3164629";
    if (!RPC_URL) throw new Error("Missing RPC_URL in .env");

    const BLOCK_TAG = parseBlockTag(process.env.BLOCK_NUMBER || "latest");
    const MOVE_PCT = Number(process.env.MOVE_PCT || "1");
    if (!(MOVE_PCT > 0)) throw new Error("MOVE_PCT must be > 0");

    const provider = new ethers.JsonRpcProvider(RPC_URL);

    const pool = new ethers.Contract(POOL_ADDRESS, ICurvePoolABI, provider);

    // Resolve token addresses from coins(i)
    const tokenInAddr = (await pool.coins(I, { blockTag: BLOCK_TAG })).toLowerCase();
    const tokenOutAddr = (await pool.coins(J, { blockTag: BLOCK_TAG })).toLowerCase();

    const tokenIn = new ethers.Contract(tokenInAddr, IERC20MetadataABI, provider);
    const tokenOut = new ethers.Contract(tokenOutAddr, IERC20MetadataABI, provider);

    const [symIn, decInRaw, symOut, decOutRaw] = await Promise.all([
        tokenIn.symbol({ blockTag: BLOCK_TAG }),
        tokenIn.decimals({ blockTag: BLOCK_TAG }),
        tokenOut.symbol({ blockTag: BLOCK_TAG }),
        tokenOut.decimals({ blockTag: BLOCK_TAG }),
    ]);

    // ethers v6 may return bigint for uint8; normalize
    const decIn = Number(decInRaw);
    const decOut = Number(decOutRaw);

    async function quoteDy(dxRaw) {
        const dy = await pool.get_dy(BigInt(I), BigInt(J), dxRaw, { blockTag: BLOCK_TAG });
        return BigInt(dy.toString());
    }

    // --- Debug print basic info ---
    console.log("--- Curve StableSwap (Factory NG) ---");
    console.log(`pool:     ${POOL_ADDRESS}`);
    console.log(`blockTag: ${BLOCK_TAG}`);
    console.log(`i->j:     ${I} -> ${J}`);
    console.log(`tokenIn:  ${symIn} (${tokenInAddr}) dec=${decIn}`);
    console.log(`tokenOut: ${symOut} (${tokenOutAddr}) dec=${decOut}`);

    // --- Robust spot estimation ---
    // Start epsilon = 1e-6 tokenIn (or 1 wei), then multiply by 10 until dy > 0.
    let epsilon = 10n ** BigInt(decIn);
    epsilon = epsilon / 1_000_000n; // 1e-6 token
    epsilon = bnMax(epsilon, 1n);

    let eps = epsilon;
    let dyEps = 0n;

    for (let t = 0; t < 18; t++) {
        dyEps = await quoteDy(eps);
        if (dyEps > 0n) break;
        eps *= 10n;
    }

    if (dyEps === 0n) {
        // If even growing epsilon yields 0, something is wrong (wrong i/j, wrong ABI, paused pool, etc.)
        // Try 1 token as last sanity check message.
        const oneToken = 10n ** BigInt(decIn);
        const dyOne = await quoteDy(oneToken);
        throw new Error(
            `Spot computed as 0: get_dy(epsilon) always 0 even after growth; get_dy(1 token)=${dyOne}. ` +
            `Check i/j, pool type, or whether this direction is swappable.`
        );
    }

    const spot1e18 = priceOutPerIn1e18(eps, decIn, dyEps, decOut);
    if (spot1e18 === 0n) {
        throw new Error("Spot computed as 0 after epsilon growth. Check decimals/i/j.");
    }

    // Target execution price factor
    // exec <= spot * (1 - MOVE_PCT/100)
    const targetNum = BigInt(Math.round((1 - MOVE_PCT / 100) * 1_000_000));
    const targetDen = 1_000_000n;
    if (targetNum <= 0n) throw new Error("MOVE_PCT too large; target <= 0");

    const targetExec1e18 = (spot1e18 * targetNum) / targetDen;

    function exec1e18(dxRaw, dyRaw) {
        return priceOutPerIn1e18(dxRaw, decIn, dyRaw, decOut);
    }

    // --- Find upper bound hi where exec <= target ---
    let lo = 0n;
    let hi = 10n ** BigInt(decIn); // start at 1 tokenIn
    let hiDy = await quoteDy(hi);
    let hiExec = exec1e18(hi, hiDy);

    // Doubling until we cross the target (or cap)
    const maxHi = (10n ** BigInt(decIn)) * 1_000_000n; // cap at 1,000,000 tokenIn (adjust if needed)
    for (let k = 0; k < 60 && hi < maxHi && hiExec > targetExec1e18; k++) {
        hi *= 2n;
        if (hi > maxHi) hi = maxHi;
        hiDy = await quoteDy(hi);
        hiExec = exec1e18(hi, hiDy);
    }

    if (hiExec > targetExec1e18) {
        const spotHuman = Number(spot1e18) / 1e18;
        const targetHuman = Number(targetExec1e18) / 1e18;
        throw new Error(
            `Could not reach target within cap. spot(out/in)~${spotHuman}, targetExec(out/in)<=${targetHuman}. ` +
            `Increase maxHi cap if pool is extremely deep.`
        );
    }

    // --- Binary search minimal dx where exec <= target ---
    let bestIn = hi;
    let bestOut = hiDy;
    let bestExec = hiExec;

    for (let iter = 0; iter < 55; iter++) {
        const mid = (lo + hi) / 2n;
        if (mid === lo) break;

        const dy = await quoteDy(mid);
        const ex = exec1e18(mid, dy);

        if (ex <= targetExec1e18) {
            bestIn = mid;
            bestOut = dy;
            bestExec = ex;
            hi = mid;
        } else {
            lo = mid;
        }
    }

    const spotHuman = Number(spot1e18) / 1e18;
    const execHuman = Number(bestExec) / 1e18;
    const impactPct = ((spotHuman - execHuman) / spotHuman) * 100;

    console.log("\n--- Spot (approx via epsilon) ---");
    console.log(`epsilonIn:  ${fmt(eps, decIn)} ${symIn}`);
    console.log(`epsilonOut: ${fmt(dyEps, decOut)} ${symOut}`);
    console.log(`spot(out/in): ${spotHuman}`);

    console.log("\n--- Result (Uniswap-like) ---");
    console.log(`Target: price impact ~${MOVE_PCT}% (execution vs spot)`);
    console.log(`tokenIn  ≈ ${fmt(bestIn, decIn)} ${symIn}`);
    console.log(`tokenOut ≈ ${fmt(bestOut, decOut)} ${symOut}`);
    console.log(`exec(out/in): ${execHuman}`);
    console.log(`impact:      ${impactPct.toFixed(4)}% (approx)`);

    console.log("\nNotes:");
    console.log("- Uses pool.get_dy(i,j,dx) (read-only) => no transactions sent.");
    console.log("- Spot is approximated by a tiny epsilon swap, auto-grown to avoid rounding-to-zero.");
    console.log("- Impact here is (spot - execution)/spot for the found amountIn.");
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
