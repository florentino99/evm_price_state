
const { ethers } = require ("ethers");
const { uniswapV2Depth } = require("../amm_state/uniswap_v2_state");
const ammLogs = require('../blockchain/get_logs_amm')
const {getPoolInfo} = require("../blockchain/get_pool_info")

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ammConst = require("../types/amm")

let CHAIN = 'ethereum'



const RPC_URL = process.env.RPC_URL || "https://still-frosty-county.quiknode.pro/ecd5b54a013b4aa1a28cca4148aa9a55a3164629";
if (!RPC_URL) {
    console.error("Missing RPC_URL env var");
    process.exit(1);
}

const POLL_MS = Number(process.env.POLL_MS ?? "3000");

async function main() {
    const provider = new ethers.JsonRpcProvider(RPC_URL);
    const net = await provider.getNetwork();
    let latest = await provider.getBlockNumber()
    while (true) {
        try {
            const currentLatest = await provider.getBlockNumber();
            let blockResult = {
                block: currentLatest,
                state: {}
            }
            if (currentLatest > latest){
                let listPool = await ammLogs.getAmmFromLog(currentLatest, currentLatest)
                let result = {}
                for (let typePool in listPool){
                    result[typePool] = listPool[typePool].swapPools
                }
                let poolInfo = await getPoolInfo(result)
                console.log("poolInfo", poolInfo)
                for (let protocol in poolInfo){
                    for(let poolsByProtocol of poolInfo[protocol]){
                        let tokens = poolsByProtocol?.tokens
                            let poolAddress = poolsByProtocol?.address
                            if (!tokens || !poolAddress){
                                continue
                            }
                        try {
                            let targetToken = ammConst.getTargetCoinFromPool(CHAIN, tokens[0].address, tokens[1].address)
                            if (targetToken){
                                if (protocol == 'uniswapV2'){
                                    let depth = await uniswapV2Depth(poolAddress, targetToken, currentLatest)
                                    console.log("uniswapV2Depth", poolAddress, targetToken, currentLatest, depth)
                                }
                            }
                        } catch (error) {
                            console.log("exception:", tokens)
                        }
                        
                    }
                   
                }
                latest = currentLatest
            }
            await sleep(POLL_MS);
        } catch (err) {
            console.error("Loop error:", err);
            await sleep(Math.max(POLL_MS, 3000));
        }
    }
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
