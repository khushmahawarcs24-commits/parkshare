import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import api from "../services/api";
import DigitalParkingPass from "../components/DigitalParkingPass";
import { formatMoney } from "../services/discovery";
import "./booking.css";

function BookingDetails() {
    const { id } = useParams();
    const [cancelling, setCancelling] = useState(false);
const [message, setMessage] = useState("");
    const [booking, setBooking] = useState(null);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [history, setHistory] = useState(null);
    const [showReportForm, setShowReportForm] = useState(false);
const [reportCategory, setReportCategory] = useState("MISBEHAVIOUR");
const [reportDescription, setReportDescription] = useState("");
const [evidenceUrl, setEvidenceUrl] = useState("");
const [submittingReport, setSubmittingReport] = useState(false);




useEffect(() => {
    const fetchBooking = async () => {
        try {
            const response = await api.get(`/bookings/${id}`);

            setBooking(response.data.booking);
        } catch (error) {
            setError(
                error.response?.data?.message ||
                "Unable to load booking details."
            );
        } finally {
            setLoading(false);
        }
    };

    fetchBooking();
}, [id]);

const handleCancelBooking = async () => {
    const confirmed = window.confirm(
        "Are you sure you want to cancel this booking?"
    );

    if (!confirmed) {
        return;
    }

    setCancelling(true);
    setError("");
    setMessage("");

    try {
        const response = await api.patch(
            `/bookings/${id}/cancel`
        );

        const updated = await api.get(`/bookings/${id}`);
        setBooking(updated.data.booking);
        setHistory(null);
        setMessage(response.data.message);
    } catch (error) {
        setError(
            error.response?.data?.message ||
            "Unable to cancel booking."
        );
    } finally {
        setCancelling(false);
    }
};
const handleReportUser = async (e) => {
    e.preventDefault();

    const reportedUserId =
        Number(booking.current_user_id) === Number(booking.seeker_id)
            ? booking.owner_id
            : booking.seeker_id;

    setSubmittingReport(true);
    setError("");
    setMessage("");

    try {
        await api.post("/reports", {
            reportedUserId,
            bookingId: booking.id,
            category: reportCategory,
            description: reportDescription,
            evidenceUrls: evidenceUrl.trim()
                ? [evidenceUrl.trim()]
                : []
        });

        setMessage("Your report has been submitted successfully. Our admin team will review it.");

setShowReportForm(false);
setReportDescription("");
setEvidenceUrl("");
setReportCategory("MISBEHAVIOUR");
        setShowReportForm(false);
        setReportDescription("");
        setEvidenceUrl("");

    } catch (error) {
        setError(
            error.response?.data?.message || "Unable to submit report."
        );
    } finally {
        setSubmittingReport(false);
    }
};
    if (loading) {
        return <h2>Loading booking...</h2>;
    }

    if (error && !booking) return <p role="alert">{error}</p>;

    if (!booking) {
        return <p>Booking not found.</p>;
    }

    const isCustomer = booking.seeker_id === booking.current_user_id;
    const canViewReceipt = isCustomer && ["SUCCESS","REFUNDED"].includes(booking.payment_status);

    async function showPaymentHistory() {
        try {
            const { data } = await api.get(`/payments/${id}/history`);
            setHistory(data.payments);
        } catch (error) {
            setError(error.response?.data?.message || "Could not load payment history.");
        }
    }

    return (
        <main className="booking-page">
            <Link to={isCustomer ? "/my-bookings" : "/owner/bookings"}>← Bookings</Link>
            <h1>Booking details</h1>
            {message && <p className="notice success" role="status">{message}</p>}
            {error && <p className="notice error" role="alert">{error}</p>}
            <section className="booking-panel">
                <h2>{booking.parking_title} · #{booking.id}</h2><p>{booking.parking_address}</p>
                <dl className="booking-fields">
                    <div><dt>Reservation</dt><dd>{booking.date} · {booking.start_time.slice(0, 5)}–{booking.end_time.slice(0, 5)}</dd></div>
                    <div><dt>Vehicle</dt><dd>{booking.vehicle_number || "Unavailable"}</dd></div>
                    <div><dt>Booking status</dt><dd>{booking.status.replaceAll("_", " ")}</dd></div>
                    <div><dt>Amount</dt><dd>{formatMoney(booking.amount)}</dd></div>
                    <div><dt>Payment status</dt><dd>{booking.payment_status}</dd></div>
                    {booking.refund_status && booking.refund_status !== "NOT_REQUESTED" && <div><dt>Refund</dt><dd>{booking.refund_status}</dd></div>}
                </dl>
                <div className="booking-actions">
                    {isCustomer && booking.status === "PENDING_PAYMENT" && <Link className="primary" to={`/payment/${id}`}>Pay now</Link>}
                    {isCustomer && ["PENDING_PAYMENT","EXPIRED","CANCELLED"].includes(booking.status) && ["PENDING","FAILED"].includes(booking.payment_status) &&
                        <button type="button" className="owner-secondary" onClick={async e=>{
                            const button=e.currentTarget;
                            button.disabled=true;
                            try {
                                const result=await api.post("/payments/"+id+"/reconcile");
                                if (result.status===202) window.alert(result.data.message);
                                else window.location.reload();
                            } catch(err) {window.alert(err.response?.data?.message || "Payment status unavailable.");}
                            finally {button.disabled=false;}
                        }}>Check payment status</button>}
                    {booking.overtime_minutes>0 && <p>Overtime: {booking.overtime_minutes} minutes. No automatic surcharge.</p>}
                    {booking.extension_of && <Link to={"/booking/"+booking.extension_of}>Original booking #{booking.extension_of}</Link>}
                    {isCustomer && booking.status==="ACTIVE" && booking.vehicle_id && booking.end_time < "23:59:00" &&
                        <Link className="owner-secondary" to={"/booking/create/"+booking.parking_space_id+"?date="+booking.date+"&startTime="+booking.end_time.slice(0,5)+"&vehicleId="+booking.vehicle_id+"&extend="+booking.id}>Extend parking</Link>}
                    {canViewReceipt && <Link className="owner-secondary" to={`/booking/${id}/receipt`}>View receipt</Link>}
                    {isCustomer && !history && <button type="button" className="owner-secondary" onClick={showPaymentHistory}>Payment history</button>}
                    {booking.can_cancel && <button type="button" className="owner-secondary" onClick={handleCancelBooking}
                        disabled={cancelling}>{cancelling ? "Cancelling…" : "Cancel booking"}</button>}
                </div>
                {history && <div><h3>Payment history</h3>{history.length === 0 ? <p>No payment attempts yet.</p> : <ul>{history.map(payment =>
                    <li key={payment.id}>{payment.status} · {formatMoney(payment.amount)} · {payment.razorpay_order_id || "Local payment"}
                        {payment.attempts.length > 0 && <ul>{payment.attempts.map(attempt => <li key={attempt.provider_payment_id}>
                            {attempt.status} · {attempt.provider_payment_id}</li>)}</ul>}</li>)}</ul>}</div>}
            </section>
            {isCustomer && ["CONFIRMED", "ACTIVE"].includes(booking.status) && <DigitalParkingPass id={id} />}
{["CONFIRMED", "ACTIVE", "COMPLETED", "NO_SHOW", "CANCELLED"].includes(
    booking.status
) && (
    <div className="booking-panel">

        <h3>Trust & Safety</h3>

        {!showReportForm && (
            <button
                type="button"
                onClick={() => setShowReportForm(true)}
            >
                Report User
            </button>
        )}

        {showReportForm && (
            <form onSubmit={handleReportUser}>
                <h4>Submit a Complaint</h4>

                <label>Complaint Category</label>

                <select
                    value={reportCategory}
                    onChange={(e) => setReportCategory(e.target.value)}
                >
                    <option value="MISBEHAVIOUR">Misbehaviour</option>
                    <option value="PAYMENT_FRAUD">Payment Fraud</option>
                    <option value="FAKE_LISTING">Fake Listing</option>
                    <option value="PROPERTY_DAMAGE">Property Damage</option>
                    <option value="PARKING_RULES_VIOLATION">
                        Parking Rules Violation
                    </option>
                    <option value="OVERSTAYING">Overstaying</option>
                    <option value="THREATS_OR_HARASSMENT">
                        Threats or Harassment
                    </option>
                    <option value="OTHER">Other</option>
                </select>

                <br /><br />

                <label>Describe the incident</label>

                <textarea
                    value={reportDescription}
                    onChange={(e) => setReportDescription(e.target.value)}
                    placeholder="Explain what happened..."
                    minLength={10}
                    maxLength={2000}
                    rows={5}
                    required
                    style={{ display: "block", width: "100%" }}
                />

                <br />

                <label>Evidence URL (Optional)</label>

                <input
                    type="url"
                    value={evidenceUrl}
                    onChange={(e) => setEvidenceUrl(e.target.value)}
                    placeholder="https://example.com/evidence"
                    style={{ display: "block", width: "100%" }}
                />

                <br />

                <button type="submit" disabled={submittingReport}>
                    {submittingReport ? "Submitting..." : "Submit Report"}
                </button>

                <button
                    type="button"
                    onClick={() => setShowReportForm(false)}
                    disabled={submittingReport}
                >
                    Cancel
                </button>
            </form>
        )}
    </div>
)}


        </main>
    );
}

export default BookingDetails;
