require("dotenv").config({ quiet: true });
const { ethers } = require("ethers");

// Your pool + direction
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

async function main() {
    const RPC_URL = process.env.RPC_URL || "https://still-frosty-county.quiknode.pro/ecd5b54a013b4aa1a28cca4148aa9a55a3164629";
    const BLOCK_TAG = parseBlockTag(process.env.BLOCK_NUMBER || "latest");
    const AMOUNT_IN_HUMAN = process.env.AMOUNT_IN || "1";

    if (!RPC_URL) throw new Error("Missing RPC_URL in .env");

    const provider = new ethers.JsonRpcProvider(RPC_URL);
    const pool = new ethers.Contract(POOL_ADDRESS, ICurvePoolABI, provider);

    // Resolve tokens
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

    const decIn = Number(decInRaw);
    const decOut = Number(decOutRaw);

    const amountInRaw = ethers.parseUnits(String(AMOUNT_IN_HUMAN), decIn);

    const dy = await pool.get_dy(BigInt(I), BigInt(J), amountInRaw, { blockTag: BLOCK_TAG });
    const amountOutRaw = BigInt(dy.toString());

    console.log("--- Curve get_dy quote ---");
    console.log(`pool:     ${POOL_ADDRESS}`);
    console.log(`blockTag: ${BLOCK_TAG}`);
    console.log(`i->j:     ${I} -> ${J}`);
    console.log(`tokenIn:  ${symIn} (${tokenInAddr}) dec=${decIn}`);
    console.log(`tokenOut: ${symOut} (${tokenOutAddr}) dec=${decOut}`);
    console.log("");
    console.log("Result:");
    console.log(`  amountIn  = ${ethers.formatUnits(amountInRaw, decIn)} ${symIn}`);
    console.log(`  amountOut = ${ethers.formatUnits(amountOutRaw, decOut)} ${symOut}`);
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
