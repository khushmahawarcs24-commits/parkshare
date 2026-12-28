import { useEffect, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router-dom";
import api from "../services/api";
import { formatMoney, localDate } from "../services/discovery";
import "./booking.css";

export default function CreateBooking() {
    const { id } = useParams();
    const [params] = useSearchParams();
    const navigate = useNavigate();
    const extensionOf=params.get("extend");
    const desiredType = params.get("vehicleType");
    const [vehicles, setVehicles] = useState(null);
    const [parking, setParking] = useState(null);
    const [review, setReview] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");

    useEffect(() => {
        const controller = new AbortController();
        const signal = controller.signal;
        Promise.all([api.get("/vehicles/my", { signal }), api.get(`/parking/${id}`, { signal })])
            .then(([vehicles, details]) => {
                setVehicles(vehicles.data.vehicles);
                setParking(details.data.parking);
            }).catch(error => {
                if (!signal.aborted) setError(error.response?.data?.message || "Unable to load booking information.");
            });
        return () => controller.abort();
    }, [id]);

    const compatible = vehicles?.filter(vehicle => {
        const type = vehicle.vehicle_type === "scooter" ? "bike" : vehicle.vehicle_type;
        return parking?.vehicle_types.includes(type) && (!["car","bike"].includes(desiredType) || type === desiredType);
    });

    async function quote(event) {
        event.preventDefault();
        const fields = Object.fromEntries(new FormData(event.currentTarget));
        const input = { ...fields, extensionOf:extensionOf || undefined, parkingId: Number(id), vehicleId: Number(fields.vehicleId) };
        setBusy(true);
        setError("");
        try {
            const { data } = await api.post("/bookings/quote", input);
            setReview({ input, summary: data.summary, requestKey: crypto.randomUUID() });
        } catch (failure) {
            setError(failure.response?.data?.message || "Could not check availability.");
        } finally { setBusy(false); }
    }

    async function reserve() {
        setBusy(true);
        setError("");
        try {
            const { data } = await api.post("/bookings/create", { ...review.input, requestKey: review.requestKey, expectedAmount: review.summary.amount });
            navigate(`/payment/${data.booking.id}`);
        } catch (failure) {
            setError(failure.response?.data?.message || "Could not reserve the parking space. Try again.");
        } finally { setBusy(false); }
    }

    return <main className="booking-page">
        <Link to={`/parking/${id}?${params}`}>← Parking details</Link>
        <h1>Reserve parking</h1>
        {parking && <p>{parking.title} · {parking.address}</p>}
        {error && <p className="notice error" role="alert">{error}</p>}
        {!vehicles && !error && <p role="status">Loading rental details…</p>}
        {vehicles && <form className="booking-panel booking-form" onSubmit={quote} hidden={Boolean(review)}>
            <h2>Choose your reservation</h2>
            {extensionOf && <p>Extend booking #{extensionOf}. Pay before the current slot ends to keep the same pass. The price below is for the extra time only.</p>}
            <div className="booking-fields">
                <label>Booking date<input type="date" name="date" readOnly={!!extensionOf} min={localDate()} defaultValue={params.get("date") || localDate()} required /></label>
                <label>Start time<input type="time" name="startTime" readOnly={!!extensionOf} defaultValue={params.get("startTime") || ""} required /></label>
                <label>End time<input type="time" name="endTime" defaultValue={params.get("endTime") || ""} required /></label>
                <label>Vehicle<select name="vehicleId" required defaultValue={params.get("vehicleId") || ""}>
                    <option value="">Select vehicle</option>
                    {compatible.filter(v=>!extensionOf || String(v.id)===params.get("vehicleId")).map(vehicle => <option key={vehicle.id} value={vehicle.id}>{vehicle.vehicle_number} · {vehicle.vehicle_type}</option>)}
                </select></label>
            </div>
            {compatible.length === 0 && <p><Link to="/my-vehicles">Add a compatible vehicle</Link> to continue.</p>}
            <button className="primary" disabled={busy || compatible.length === 0}>{busy ? "Checking…" : "Review booking"}</button>
        </form>}
        {review && <section className="booking-panel" aria-labelledby="booking-summary">
            <h2 id="booking-summary">Booking summary</h2>
            <dl className="booking-fields">
                <div><dt>Reservation</dt><dd>{review.summary.date} · {review.summary.startTime}–{review.summary.endTime}</dd></div>
                <div><dt>Vehicle</dt><dd>{review.summary.vehicle_number}</dd></div>
                <div><dt>Availability</dt><dd>{review.summary.available_spaces} available</dd></div>
                <div><dt>Rate</dt><dd>{formatMoney(review.summary.price_per_hour)}/hr</dd></div>
                <div><dt>Billable hours</dt><dd>{review.summary.billable_hours}</dd></div>
                <div><dt>Total</dt><dd>{formatMoney(review.summary.amount)}</dd></div>
            </dl>
            <div className="booking-actions">
                <button className="owner-secondary" type="button" disabled={busy} onClick={() => { setReview(null); setError(""); }}>Change reservation</button>
                <button className="primary" type="button" disabled={busy} onClick={reserve}>{busy ? "Reserving…" : "Proceed to payment"}</button>
            </div>
        </section>}
    </main>;
}
