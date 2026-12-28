import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import api from "../services/api";
import { formatMoney } from "../services/discovery";
import "./booking.css";

export default function BookingReceipt() {
    const { id } = useParams();
    const [receipt, setReceipt] = useState(null);
    const [error, setError] = useState("");
    useEffect(() => {
        const controller = new AbortController();
        api.get(`/bookings/${id}/receipt`, { signal: controller.signal })
            .then(({ data }) => setReceipt(data.receipt))
            .catch(error => {
                if (!controller.signal.aborted) setError(error.response?.data?.message || "Could not load the receipt.");
            });
        return () => controller.abort();
    }, [id]);
    return <main className="booking-page booking-receipt">
        <div className="receipt-controls"><Link to={`/booking/${id}`}>← Booking details</Link>
            {receipt && <button type="button" className="primary" onClick={() => window.print()}>Print / Save PDF</button>}</div>
        {error && <p className="notice error" role="alert">{error}</p>}
        {!receipt && !error && <p role="status">Loading receipt…</p>}
        {receipt && <article className="booking-panel">
            <p>ParkShare</p><h1>Booking receipt</h1><p>Receipt {receipt.receipt_number}</p>
            <dl className="booking-fields">
                <div><dt>Customer</dt><dd>{receipt.customer_name}</dd></div>
                <div><dt>Booking ID</dt><dd>#{receipt.booking_id}</dd></div>
                <div><dt>Parking</dt><dd>{receipt.parking_title}<br />{receipt.address}</dd></div>
                <div><dt>Reservation</dt><dd>{receipt.date} · {receipt.start_time.slice(0, 5)}–{receipt.end_time.slice(0, 5)}</dd></div>
                {receipt.extensions?.map(x=><div key={x.id}><dt>Included extension to {x.end}</dt><dd><Link to={"/booking/"+x.id+"/receipt"}>{formatMoney(x.amount)} ? Receipt #{x.id}</Link></dd></div>)}
                <div><dt>Amount paid</dt><dd>{formatMoney(receipt.amount)}</dd></div>
                <div><dt>Payment status</dt><dd>{receipt.payment_status}</dd></div>
                <div><dt>Razorpay payment ID</dt><dd>{receipt.razorpay_payment_id || "Unavailable"}</dd></div>
                <div><dt>Razorpay order ID</dt><dd>{receipt.razorpay_order_id || "Unavailable"}</dd></div>
                <div><dt>Paid on</dt><dd>{new Date(receipt.paid_at).toLocaleString()}</dd></div>
                {receipt.refund_status !== "NOT_REQUESTED" && <div><dt>Refund</dt><dd>{receipt.refund_status} · {formatMoney(receipt.refund_amount)}</dd></div>}
            </dl>
            {receipt.razorpay_order_id && <p>Razorpay Test Mode receipt.</p>}
        </article>}
    </main>;
}
