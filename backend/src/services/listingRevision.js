const {randomUUID} = require("node:crypto");
const keys = ["title","description","address","latitude","longitude","vehicle_types","photos"];

function preview(row) {
    const {proposed_edit, ...live} = row;
    return proposed_edit ? {...live,...proposed_edit,live_title:live.title,live_address:live.address} : live;
}

async function propose(client, listing, changes) {
    const version = {...listing,...listing.proposed_edit,...changes};
    const draft = Object.fromEntries(keys.map(key => [key,version[key]]));
    Object.assign(draft,{approval_status:"PENDING",rejection_reason:null,revision:randomUUID()});
    await client.query("UPDATE parking_spaces SET proposed_edit=$2 WHERE id=$1",[listing.id,draft]);
    return preview({...listing,proposed_edit:draft});
}

async function decide(client,listing,approval,reason) {
    const proposal=listing.proposed_edit;
    if (approval==="REJECTED") {
        const rejected={...proposal,approval_status:approval,rejection_reason:reason};
        await client.query("UPDATE parking_spaces SET proposed_edit=$2 WHERE id=$1",[listing.id,rejected]);
        return preview({...listing,proposed_edit:rejected});
    }
    const {rows:[updated]}=await client.query(
        `UPDATE parking_spaces SET title=$2,description=$3,address=$4,latitude=$5,longitude=$6,
         vehicle_types=$7,photos=$8,proposed_edit=NULL WHERE id=$1 RETURNING *`,
        [listing.id,...keys.map(key=>proposal[key])]);
    await client.query(
        "DELETE FROM parking_images WHERE parking_space_id=$1 AND NOT (('/api/parking/images/'||id::text)=ANY($2::text[]))",
        [listing.id,updated.photos||[]]);
    return updated;
}
module.exports={preview,propose,decide};
