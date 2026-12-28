import { useCallback, useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import api from "../services/api";
import { formatMoney } from "../services/discovery";
import "./booking.css";

let checkoutScript;
function loadCheckout() {
    if (window.Razorpay) return Promise.resolve();
    checkoutScript ??= new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "https://checkout.razorpay.com/v1/checkout.js";
        script.onload = resolve;
        script.onerror = () => {
            checkoutScript = null;
            script.remove();
            reject(new Error("Razorpay Checkout could not load."));
        };
        document.head.append(script);
    });
    return checkoutScript;
}

export default function Payment() {
    const { id } = useParams();
    const navigate = useNavigate();
    const [booking, setBooking] = useState(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const mounted = useRef(false);
    const checkout = useRef(null);

    const refresh = useCallback(async signal => {
        const { data } = await api.get(`/bookings/${id}`, { signal });
        if (signal?.aborted || !mounted.current) return;
        setBooking(data.booking);
        if (data.booking.status==="EXTENSION_PAID") navigate("/booking/"+data.booking.extension_of,{replace:true});
        if (["CONFIRMED","ACTIVE","COMPLETED"].includes(data.booking.status)) navigate(`/booking/${id}`, { replace: true });
    }, [id, navigate]);

    useEffect(() => {
        mounted.current = true;
        const controller = new AbortController();
        const update = () => refresh(controller.signal).catch(failure => {
            if (!controller.signal.aborted) setError(failure.response?.data?.message || "Could not check booking status.");
        });
        update();
        const interval = window.setInterval(update, 4000);
        return () => {
            mounted.current = false;
            controller.abort();
            window.clearInterval(interval);
            checkout.current?.close();
        };
    }, [refresh]);

    async function pay() {
        setBusy(true);
        setError("");
        setNotice("");
        try {
            const { data } = await api.post(`/payments/${id}/create`);
            await loadCheckout();
            if (!mounted.current) return;
            checkout.current = new window.Razorpay({
                key: data.razorpay.keyId,
                order_id: data.razorpay.orderId,
                amount: data.razorpay.amount,
                currency: data.razorpay.currency,
                name: "ParkShare",
                description: `Parking reservation #${id}`,
                modal: { ondismiss() { if (mounted.current) setBusy(false); } },
                handler: async response => {
                    setNotice("Checking payment with Razorpay…");
                    try {
                        const result = await api.post(`/payments/${id}/verify`, response);
                        if (result.status === 202) setNotice(result.data.message);
                        await refresh();
                    } catch (failure) {
                        if (mounted.current) setError(failure.response?.data?.message || "Verification is pending. Check your booking before paying again.");
                    } finally { if (mounted.current) setBusy(false); }
                }
            });
            checkout.current.on("payment.failed", (response) => {
                const paymentId = response.error?.metadata?.payment_id;
                if (paymentId) api.post(`/payments/${id}/attempt`, { paymentId }).then(() => refresh()).catch(() => {});
                if (mounted.current) setError("Razorpay reported an unsuccessful attempt. Retry in Checkout or return to the booking.");
            });
            checkout.current.open();
        } catch (failure) {
            if (mounted.current) {
                setError(failure.response?.data?.message || failure.message || "Unable to open Razorpay Checkout.");
                setBusy(false);
            }
        }
    }

    return <main className="booking-page">
        <Link to={`/booking/${id}`}>← Booking details</Link>
        <h1>Parking payment</h1>
        {error && <p className="notice error" role="alert">{error}</p>}
        {notice && <p className="notice success" role="status">{notice}</p>}
        {!booking && !error && <p role="status">Loading payment information…</p>}
        {booking && <section className="booking-panel">
            <h2>{booking.parking_title}</h2>
            <p>Booking #{booking.id} · {booking.date} · {booking.start_time.slice(0, 5)}–{booking.end_time.slice(0, 5)}</p>
            <dl className="booking-fields"><div><dt>Total</dt><dd>{formatMoney(booking.amount)}</dd></div>
                <div><dt>Payment status</dt><dd>{booking.payment_status}</dd></div>
                {booking.expires_at && booking.status === "PENDING_PAYMENT" && <div><dt>Hold expires</dt>
                    <dd>{new Date(booking.expires_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}</dd></div>}</dl>
            {booking.status === "PENDING_PAYMENT" ? <>
                <p>Razorpay Test Mode</p>
                <button className="primary" type="button" disabled={busy || notice.includes("awaiting capture")} onClick={pay}>
                    {busy ? "Checkout in progress…" : "Open Razorpay Checkout"}</button>
            </> : <p>This booking is {booking.status.toLowerCase().replaceAll("_", " ")}. Return to the booking for more information.</p>}
        </section>}
    </main>;
}
