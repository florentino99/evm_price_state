require("dotenv").config({ quiet: true });

const { ethers } = require("ethers");

// -------------------- Uniswap V3 minimal ABIs --------------------
const IUniswapV3PoolABI = [
    "function slot0() view returns (uint160 sqrtPriceX96,int24 tick,uint16 observationIndex,uint16 observationCardinality,uint16 observationCardinalityNext,uint8 feeProtocol,bool unlocked)",
    "function liquidity() view returns (uint128)",
    "function fee() view returns (uint24)",
    "function tickSpacing() view returns (int24)",
    "function tickBitmap(int16) view returns (uint256)",
    "function ticks(int24) view returns (uint128 liquidityGross,int128 liquidityNet,uint256 feeGrowthOutside0X128,uint256 feeGrowthOutside1X128,int56 tickCumulativeOutside,uint160 secondsPerLiquidityOutsideX128,uint32 secondsOutside,bool initialized)",
    "function token0() view returns (address)",
    "function token1() view returns (address)",
];

const IERC20MetadataABI = [
    "function symbol() view returns (string)",
    "function decimals() view returns (uint8)",
];

// -------------------- Constants --------------------
const Q96 = 2n ** 96n;
const MAX_UINT256 = (1n << 256n) - 1n;

// TickMath constants
const MIN_TICK = -887272;
const MAX_TICK = 887272;
const MIN_SQRT_RATIO = 4295128739n;
const MAX_SQRT_RATIO = 1461446703485210103287273052203988822378723970342n;

// -------------------- Utils --------------------
function parseBlockTag(raw) {
    if (!raw || raw === "latest") return "latest";
    const n = Number(raw);
    if (!Number.isFinite(n) || n <= 0) return "latest";
    return n;
}

function bi(x) {
    return BigInt(x.toString());
}

function fmt(amountBI, decimals) {
    return ethers.formatUnits(amountBI, decimals);
}

// floor division for BigInt (toward -infinity)
function divFloor(a, b) {
    if (b === 0n) throw new Error("div by zero");
    let q = a / b;
    const r = a % b;
    if (r !== 0n && ((r > 0n) !== (b > 0n))) q -= 1n;
    return q;
}

function modFloor(a, b) {
    const r = a % b;
    return r >= 0n ? r : r + (b >= 0n ? b : -b);
}

function ceilDiv(a, b) {
    if (b === 0n) throw new Error("div by zero");
    if (a === 0n) return 0n;
    const q = a / b;
    const r = a % b;
    return r === 0n ? q : q + 1n;
}

// Apply fee for V3 (fee in hundredths of a bip, denominator = 1e6)
function addFeeUp(amountNoFee, feePips) {
    const DEN = 1_000_000n;
    const fee = BigInt(feePips);
    const denom = DEN - fee;
    // ceil(amountNoFee * DEN / (DEN - fee))
    return ceilDiv(amountNoFee * DEN, denom);
}

// integer sqrt for BigInt (floor)
function isqrt(n) {
    if (n < 0n) throw new Error("sqrt of negative");
    if (n < 2n) return n;
    let x0 = n;
    let x1 = (x0 + 1n) >> 1n;
    while (x1 < x0) {
        x0 = x1;
        x1 = (x1 + n / x1) >> 1n;
    }
    return x0;
}

// -------------------- TickMath (port from v3-core) --------------------
function getSqrtRatioAtTick(tick) {
    if (tick < MIN_TICK || tick > MAX_TICK) throw new Error("TICK_OUT_OF_RANGE");
    let absTick = tick < 0 ? -tick : tick;

    let ratio =
        (absTick & 0x1) !== 0
            ? 0xfffcb933bd6fad37aa2d162d1a594001n
            : 0x100000000000000000000000000000000n;

    if ((absTick & 0x2) !== 0) ratio = (ratio * 0xfff97272373d413259a46990580e213an) >> 128n;
    if ((absTick & 0x4) !== 0) ratio = (ratio * 0xfff2e50f5f656932ef12357cf3c7fdccn) >> 128n;
    if ((absTick & 0x8) !== 0) ratio = (ratio * 0xffe5caca7e10e4e61c3624eaa0941cd0n) >> 128n;
    if ((absTick & 0x10) !== 0) ratio = (ratio * 0xffcb9843d60f6159c9db58835c926644n) >> 128n;
    if ((absTick & 0x20) !== 0) ratio = (ratio * 0xff973b41fa98c081472e6896dfb254c0n) >> 128n;
    if ((absTick & 0x40) !== 0) ratio = (ratio * 0xff2ea16466c96a3843ec78b326b52861n) >> 128n;
    if ((absTick & 0x80) !== 0) ratio = (ratio * 0xfe5dee046a99a2a811c461f1969c3053n) >> 128n;
    if ((absTick & 0x100) !== 0) ratio = (ratio * 0xfcbe86c7900a88aedcffc83b479aa3a4n) >> 128n;
    if ((absTick & 0x200) !== 0) ratio = (ratio * 0xf987a7253ac413176f2b074cf7815e54n) >> 128n;
    if ((absTick & 0x400) !== 0) ratio = (ratio * 0xf3392b0822b70005940c7a398e4b70f3n) >> 128n;
    if ((absTick & 0x800) !== 0) ratio = (ratio * 0xe7159475a2c29b7443b29c7fa6e889d9n) >> 128n;
    if ((absTick & 0x1000) !== 0) ratio = (ratio * 0xd097f3bdfd2022b8845ad8f792aa5825n) >> 128n;
    if ((absTick & 0x2000) !== 0) ratio = (ratio * 0xa9f746462d870fdf8a65dc1f90e061e5n) >> 128n;
    if ((absTick & 0x4000) !== 0) ratio = (ratio * 0x70d869a156d2a1b890bb3df62baf32f7n) >> 128n;
    if ((absTick & 0x8000) !== 0) ratio = (ratio * 0x31be135f97d08fd981231505542fcfa6n) >> 128n;
    if ((absTick & 0x10000) !== 0) ratio = (ratio * 0x9aa508b5b7a84e1c677de54f3e99bc9n) >> 128n;
    if ((absTick & 0x20000) !== 0) ratio = (ratio * 0x5d6af8dedb81196699c329225ee604n) >> 128n;
    if ((absTick & 0x40000) !== 0) ratio = (ratio * 0x2216e584f5fa1ea926041bedfe98n) >> 128n;
    if ((absTick & 0x80000) !== 0) ratio = (ratio * 0x48a170391f7dc42444e8fa2n) >> 128n;

    if (tick > 0) ratio = MAX_UINT256 / ratio;

    // back to Q64.96
    // round up: (ratio >> 32) + (ratio % (1<<32) == 0 ? 0 : 1)
    const rShift = ratio >> 32n;
    const rRem = ratio & ((1n << 32n) - 1n);
    return rRem === 0n ? rShift : (rShift + 1n);
}

// -------------------- SqrtPriceMath deltas (port logic) --------------------
function amount1Delta(liquidity, sqrtA, sqrtB) {
    // ceil( L * (sqrtB - sqrtA) / Q96 )
    if (sqrtA > sqrtB) [sqrtA, sqrtB] = [sqrtB, sqrtA];
    const diff = sqrtB - sqrtA;
    return ceilDiv(BigInt(liquidity) * diff, Q96);
}

function amount0Delta(liquidity, sqrtA, sqrtB) {
    // ceil( (L<<96) * (sqrtB - sqrtA) / (sqrtB * sqrtA) )
    if (sqrtA > sqrtB) [sqrtA, sqrtB] = [sqrtB, sqrtA];
    const diff = sqrtB - sqrtA;
    const num = (BigInt(liquidity) << 96n) * diff;
    const den = sqrtB * sqrtA;
    return ceilDiv(num, den);
}

// -------------------- TickBitmap scanning --------------------
function compressTick(tick, tickSpacing) {
    // compressed = floor(tick / tickSpacing)
    return Number(divFloor(BigInt(tick), BigInt(tickSpacing)));
}

function wordPosOf(compressed) {
    // int16 word position = compressed >> 8
    return Math.floor(compressed / 256);
}

function bitPosOf(compressed) {
    let m = compressed % 256;
    if (m < 0) m += 256;
    return m;
}

function msb256(x) {
    // x is BigInt <= 2^256-1 and > 0
    let r = 0;
    let v = x;
    while (v > 1n) { v >>= 1n; r++; }
    return r; // 0..255
}

function lsb256(x) {
    // x is BigInt > 0
    let r = 0;
    let v = x;
    while ((v & 1n) === 0n) { v >>= 1n; r++; }
    return r;
}

async function nextInitializedTick(pool, tick, tickSpacing, zeroForOne, blockTag) {
    // returns { nextTick, initialized }
    const compressed = compressTick(tick, tickSpacing);

    if (zeroForOne) {
        // search <= current compressed
        let wordPos = wordPosOf(compressed);
        let bitPos = bitPosOf(compressed);
        while (true) {
            const bitmap = bi(await pool.tickBitmap(wordPos, { blockTag }));
            const mask = (1n << BigInt(bitPos + 1)) - 1n; // bits 0..bitPos
            const masked = bitmap & mask;

            if (masked !== 0n) {
                const msb = msb256(masked);
                const nextComp = (wordPos * 256) + msb;
                return { nextTick: nextComp * tickSpacing, initialized: true };
            }

            // move to previous word
            wordPos -= 1;
            bitPos = 255;
            // safety for extreme
            if (wordPos < -40000) return { nextTick: MIN_TICK, initialized: false };
        }
    } else {
        // search > current compressed
        let wordPos = wordPosOf(compressed);
        let bitPos = bitPosOf(compressed);
        while (true) {
            const bitmap = bi(await pool.tickBitmap(wordPos, { blockTag }));
            // bits bitPos+1..255
            const maskLow = (1n << BigInt(bitPos + 1)) - 1n; // 0..bitPos
            const mask = MAX_UINT256 ^ maskLow;
            const masked = bitmap & mask;

            if (masked !== 0n) {
                const lsb = lsb256(masked);
                const nextComp = (wordPos * 256) + lsb;
                return { nextTick: nextComp * tickSpacing, initialized: true };
            }

            // move to next word
            wordPos += 1;
            bitPos = -1; // so mask becomes all bits in next loop
            if (wordPos > 40000) return { nextTick: MAX_TICK, initialized: false };
        }
    }
}

// -------------------- Main simulation --------------------
async function main() {
    let time1 = Date.now();
    const RPC_URL = "https://still-frosty-county.quiknode.pro/ecd5b54a013b4aa1a28cca4148aa9a55a3164629"
    const POOL_ADDRESS = "0x4e68Ccd3E89f51C3074ca5072bbAC773960dFa36";
    const MOVE_PCT = Number(process.env.MOVE_PCT || "20");
    const DIRECTION = String(process.env.DIRECTION || "up").toLowerCase(); // up|down
    const BLOCK_TAG = parseBlockTag(process.env.BLOCK_NUMBER || "latest");

    if (!RPC_URL) throw new Error("Missing RPC_URL");
    if (!POOL_ADDRESS) throw new Error("Missing POOL_ADDRESS");
    if (!(MOVE_PCT > 0)) throw new Error("MOVE_PCT must be > 0");
    if (!["up", "down"].includes(DIRECTION)) throw new Error('DIRECTION must be "up" or "down"');

    const provider = new ethers.JsonRpcProvider(RPC_URL);
    const pool = new ethers.Contract(POOL_ADDRESS, IUniswapV3PoolABI, provider);

    const [token0Addr, token1Addr, slot0, L0, feePips, tickSpacing] = await Promise.all([
        pool.token0({ blockTag: BLOCK_TAG }),
        pool.token1({ blockTag: BLOCK_TAG }),
        pool.slot0({ blockTag: BLOCK_TAG }),
        pool.liquidity({ blockTag: BLOCK_TAG }),
        pool.fee({ blockTag: BLOCK_TAG }),
        pool.tickSpacing({ blockTag: BLOCK_TAG }),
    ]);

    const sqrtP0 = bi(slot0.sqrtPriceX96);
    const tick0 = Number(slot0.tick);
    let L = bi(L0);

    const t0 = new ethers.Contract(token0Addr, IERC20MetadataABI, provider);
    const t1 = new ethers.Contract(token1Addr, IERC20MetadataABI, provider);
    const [sym0, dec0, sym1, dec1] = await Promise.all([
        t0.symbol({ blockTag: BLOCK_TAG }),
        t0.decimals({ blockTag: BLOCK_TAG }),
        t1.symbol({ blockTag: BLOCK_TAG }),
        t1.decimals({ blockTag: BLOCK_TAG }),
    ]);

    // Target sqrt price for +/- MOVE_PCT on token1/token0
    // Ptarget = P0 * (1±pct), sqrtPtarget = sqrtP0 * sqrt(1±pct)
    const factor = (DIRECTION === "up") ? (1 + MOVE_PCT / 100) : (1 - MOVE_PCT / 100);
    if (!(factor > 0)) throw new Error("Invalid factor (down too large)");

    // approximate sqrt(factor) in rational: use big integer sqrt on 1e18-scaled
    // s = sqrt(factor) ≈ sqrt( round(factor * 1e18) ) / 1e9
    const scale = 10n ** 18n;
    const fScaled = BigInt(Math.round(factor * 1e18));
    const sScaled = isqrt(fScaled); // sqrt(f*1e18) => sqrt(f)*1e9
    // sqrtPtarget = sqrtP0 * sScaled / 1e9
    const sqrtPtarget = (sqrtP0 * sScaled) / (10n ** 9n);

    // Direction in Uniswap terms:
    // token1/token0 up => price increases => tick increases => swap token1 in (zeroForOne=false)
    // token1/token0 down => price decreases => tick decreases => swap token0 in (zeroForOne=true)
    const zeroForOne = (DIRECTION === "down");

    // bounds
    const sqrtLimitMin = MIN_SQRT_RATIO + 1n;
    const sqrtLimitMax = MAX_SQRT_RATIO - 1n;

    if (sqrtPtarget <= sqrtLimitMin || sqrtPtarget >= sqrtLimitMax) {
        throw new Error("Target sqrt price out of bounds");
    }

    // Simulate moving sqrtP from sqrtP0 to sqrtPtarget with tick crossing
    let sqrtP = sqrtP0;
    let tick = tick0;

    let amountInNoFee = 0n;
    let amountOut = 0n;

    while (sqrtP !== sqrtPtarget) {
        const { nextTick, initialized } = await nextInitializedTick(
            pool,
            tick,
            Number(tickSpacing),
            zeroForOne,
            BLOCK_TAG
        );

        // Clamp nextTick to min/max
        const clampedNextTick = Math.max(MIN_TICK, Math.min(MAX_TICK, nextTick));
        const sqrtAtNextTick = getSqrtRatioAtTick(clampedNextTick);

        // Determine the next sqrt price to move to in this step
        let sqrtQ;
        if (zeroForOne) {
            // price decreasing
            sqrtQ = sqrtAtNextTick < sqrtPtarget ? sqrtPtarget : sqrtAtNextTick;
        } else {
            // price increasing
            sqrtQ = sqrtAtNextTick > sqrtPtarget ? sqrtPtarget : sqrtAtNextTick;
        }

        // Accumulate deltas for moving from sqrtP -> sqrtQ with current L
        if (zeroForOne) {
            // token0 in, token1 out
            const dx = amount0Delta(L, sqrtQ, sqrtP); // note order doesn't matter in helper
            const dy = amount1Delta(L, sqrtQ, sqrtP);
            amountInNoFee += dx;
            amountOut += dy;
        } else {
            // token1 in, token0 out
            const dy = amount1Delta(L, sqrtP, sqrtQ);
            const dx = amount0Delta(L, sqrtP, sqrtQ);
            amountInNoFee += dy;
            amountOut += dx;
        }

        // Update tick & liquidity if we hit an initialized tick boundary (cross)
        // If sqrtQ == sqrtAtNextTick (not just target), we crossed that tick
        const hitBoundary = (sqrtQ === sqrtAtNextTick) && initialized;

        sqrtP = sqrtQ;

        if (hitBoundary) {
            const tickInfo = await pool.ticks(clampedNextTick, { blockTag: BLOCK_TAG });
            const liquidityNet = BigInt(tickInfo.liquidityNet.toString()); // signed int128

            console.log("\n--- Tick crossed ---");
            console.log(`crossedTick: ${clampedNextTick}`);
            console.log(`liquidityNet: ${liquidityNet.toString()}`);
            console.log(`L before: ${L.toString()}`);

            if (zeroForOne) {
                // moving left (price down): L = L - liquidityNet
                L = L - liquidityNet;
            } else {
                // moving right (price up): L = L + liquidityNet
                L = L + liquidityNet;
            }

            // Update current tick after crossing:
            // - if zeroForOne: tick = nextTick - 1
            // - else: tick = nextTick
            tick = zeroForOne ? (clampedNextTick - 1) : clampedNextTick;
        } else {
            // We reached target within current range; stop.
            break;
        }
    }

    // Apply fee to compute user amountIn
    const amountInUser = addFeeUp(amountInNoFee, feePips);

    // Determine tokenIn/out metadata
    const tokenInSym = zeroForOne ? sym0 : sym1;
    const tokenInDec = zeroForOne ? dec0 : dec1;
    const tokenOutSym = zeroForOne ? sym1 : sym0;
    const tokenOutDec = zeroForOne ? dec1 : dec0;

    console.log("--- Uniswap v3 (tick-cross accurate) ---");
    console.log(`pool:      ${POOL_ADDRESS}`);
    console.log(`blockTag:   ${BLOCK_TAG}`);
    console.log(`token0:     ${sym0} (${token0Addr}) dec=${dec0}`);
    console.log(`token1:     ${sym1} (${token1Addr}) dec=${dec1}`);
    console.log(`fee:        ${feePips} (1e-6)`);
    console.log(`tick0:      ${tick0}`);
    console.log(`sqrtP0:     ${sqrtP0.toString()}`);
    console.log(`target:     price(token1/token0) ${DIRECTION} ~${MOVE_PCT}%`);
    console.log(`sqrtPtarget:${sqrtPtarget.toString()}`);

    console.log("\n--- Result (Uniswap-like) ---");
    console.log(`tokenIn  ≈ ${fmt(amountInUser, tokenInDec)} ${tokenInSym}   (user, incl fee)`);
    console.log(`tokenIn  ≈ ${fmt(amountInNoFee, tokenInDec)} ${tokenInSym}   (effective, excl fee)`);
    console.log(`tokenOut ≈ ${fmt(amountOut, tokenOutDec)} ${tokenOutSym}`);

    console.log("\nNotes:");
    console.log("- This walks initialized ticks via tickBitmap/ticks and updates active liquidity (L) at crossings.");
    console.log("- Amounts are computed to move sqrtPrice exactly to target (subject to integer rounding like the EVM).");
    console.log("- If you want the exact same rounding as swap() in edge cases, we can tighten rounding modes further.");

    let time2 = Date.now();
    console.log("finish time",time2 - time1 )
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
