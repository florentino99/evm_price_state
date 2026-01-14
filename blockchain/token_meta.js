const { ethers } = require("ethers");

const RPC_URL = "https://still-frosty-county.quiknode.pro/ecd5b54a013b4aa1a28cca4148aa9a55a3164629"
const provider = new ethers.JsonRpcProvider(RPC_URL);

const ERC20_ABI = [
    "function symbol() view returns (string)",
    "function decimals() view returns (uint8)",
];

function norm(a) {
    return String(a || "").toLowerCase();
}

async function safeCall(fn, fallback = null) {
    try {
        return await fn();
    } catch {
        return fallback;
    }
}

async function getTokenInfo(provider, tokenAddr) {
    const address = norm(tokenAddr);
    if (
        address === "0x0000000000000000000000000000000000000000" ||
        address === "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee"
    ) {
        return { address, symbol: "ETH", decimals: 18 };
    }

    const t = new ethers.Contract(address, ERC20_ABI, provider);

    const symbol = await safeCall(async () => {
        const s = await t.symbol();
        return typeof s === "string" ? s : String(s);
    }, "UNKNOWN");

    const decimals = await safeCall(async () => Number(await t.decimals()), null);

    return {
        address,
        symbol: symbol ?? "UNKNOWN",
        decimals: Number.isFinite(decimals) ? decimals : null,
    };
}

async function test(){
    let result = await getTokenInfo(provider, "0xdac17f958d2ee523a2206206994597c13d831ec7")
    console.log(result)
}
test()