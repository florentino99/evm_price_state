const { MongoClient } = require("mongodb");
const uri = "mongodb://localhost:27017";


const quote_list = {
    "0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48": 0,
    "0xdac17f958d2ee523a2206206994597c13d831ec7": 1,
    "0x6b175474e89094c44da98b954eedeac495271d0f": 2,
    "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2": 3
}

const base_list = {
    "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2": 0
}


async function getLargestPoolsBy7DVolume() {
    const client = new MongoClient(uri);
    let largeVolumePool = {}
    try {
        await client.connect();

        const db = client.db("birdeye_ethereum");
        const collection = db.collection("pairs");

        const now = Math.floor(Date.now() / 1000);
        const sevenDaysAgo = now - 7 * 24 * 60 * 60;

        const cursor = collection.find({
            lastTradeUnixTime: { $gte: sevenDaysAgo }
        });

        while (await cursor.hasNext()) {
            const doc = await cursor.next();
            let baseAddress = doc?.base?.address
            let quoteAddress = doc?.quote?.address
            if (baseAddress && quoteAddress){
                if (quote_list[baseAddress] && base_list[quoteAddress]){
                    if (!largeVolumePool[quoteAddress]){
                        largeVolumePool[quoteAddress] = []
                    }
                    largeVolumePool[quoteAddress].push({
                        address: doc.address,
                        amount: doc.amountQuote
                    })

                }else if (quote_list[quoteAddress] && base_list[baseAddress]){
                    if (!largeVolumePool[baseAddress]){
                        largeVolumePool[baseAddress] = []
                    }
                    largeVolumePool[baseAddress].push({
                        address: doc.address,
                        amount: doc.amountBase
                    })
                }
            }
        }

    } catch (err) {
        console.error(err);
    } finally {
        await client.close();
    }

    for (const baseAddress in largeVolumePool) {
        largeVolumePool[baseAddress].sort((a, b) => b.amount - a.amount)
    }
    return largeVolumePool
}

async function filterLargePoolFormBlockData(){
    
}
async function getPoolState(poolList){

}

module.exports = {
    getLargestPoolsBy7DVolume
}