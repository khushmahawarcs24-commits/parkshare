const { randomUUID } = require("node:crypto");
const db = require("../config/db");
const { withOwnedParking, httpError } = require("../services/ownedParking");

const prefix = "/api/parking/images/";
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const sharp = require("sharp");

async function decodePhoto(file) {
    const options = {limitInputPixels: 16000000, failOn:"warning"};
    try {
        const source = sharp(file.buffer,options);
        const info = await source.metadata();
        if (!["jpeg","png","webp","gif"].includes(info.format) || (info.pages || 1) > 1 ||
            !info.width || !info.height || Math.max(info.width,info.height)>8192) throw Error();
        return await source.rotate().resize(2048,2048,{fit:"inside",withoutEnlargement:true})
            .webp({quality:85}).toBuffer();
    } catch {
        throw httpError(400,"Choose a valid still JPEG, PNG, WebP or GIF, up to 16 megapixels and 8192 pixels per side.");
    }
}

const uploadParkingImages = withOwnedParking(async (req, client, parking) => {
    const photos = parking.proposed_edit?.photos ?? parking.photos ?? [];
    if (!req.files?.length || photos.length + req.files.length > 5) {
        throw httpError(400, "Select images within the limit of five per listing.");
    }
    const uploadedImages = [];
    for (const file of req.files) {
        const contents = await decodePhoto(file);
        const id = randomUUID();
        await client.query(
            "INSERT INTO parking_images (id, parking_space_id, content_type, contents) VALUES ($1, $2, $3, $4)",
            [id, parking.id, "image/webp", contents]
        );
        uploadedImages.push({ url: prefix + id });
    }
    const updated = await setPhotos(client, parking, photos.concat(uploadedImages.map(file => file.url)));
    return [201, { parking: updated, uploadedImages, message: "Parking images uploaded." }];
});

const deleteParkingImage = withOwnedParking(async (req, client, parking) => {
    const { imageUrl } = req.body;
    const photos = parking.proposed_edit?.photos ?? parking.photos ?? [];
    if (typeof imageUrl !== "string" || !photos.includes(imageUrl)) {
        throw httpError(404, "Image not found in this listing.");
    }
    const id = imageUrl.startsWith(prefix) && imageUrl.slice(prefix.length);
    if (id && uuid.test(id) && !(parking.approval_status==="APPROVED" && parking.photos?.includes(imageUrl))) {
        await client.query("DELETE FROM parking_images WHERE id = $1 AND parking_space_id = $2", [id, parking.id]);
    }
    const updated = await setPhotos(client, parking, photos.filter(photo => photo !== imageUrl));
    return [200, { parking: updated, message: "Image removed from the listing." }];
});

async function setPhotos(client, parking, photos) {
    if (parking.approval_status==="APPROVED") return require("../services/listingRevision").propose(client,parking,{photos});
    const id=parking.id;
    const { rows: [updated] } = await client.query(
        `UPDATE parking_spaces SET photos = $2,
         approval_status = 'PENDING', rejection_reason = NULL
         WHERE id = $1 RETURNING id, photos, approval_status, rejection_reason`, [id, photos]
    );
    return updated;
}

async function getParkingImage(req, res) {
    if (!uuid.test(req.params.imageId)) return res.sendStatus(404);
    const { rows: [image] } = await db.query(
        `SELECT i.content_type, i.contents FROM parking_images i
         JOIN parking_spaces p ON p.id = i.parking_space_id
         JOIN users u ON u.id=p.owner_id WHERE i.id = $1 AND
            (p.owner_id=$2 OR $3::boolean OR (p.archived_at IS NULL AND p.admin_deactivated_at IS NULL
             AND ('/api/parking/images/'||i.id::text)=ANY(p.photos) AND p.approval_status='APPROVED' AND p.is_available AND u.account_status='ACTIVE'))`,
        [req.params.imageId,req.user?.userId ?? null,req.user?.role==="admin"]
    );
    if (!image) return res.sendStatus(404);
    return res.set({ "Content-Type": image.content_type, "X-Content-Type-Options": "nosniff" }).send(image.contents);
}

module.exports = { uploadParkingImages, deleteParkingImage, getParkingImage };
