import { useEffect, useState } from "react";
import api from "../services/api";

const currency = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });
const metrics = [
    ["grossAmount", "Gross bookings"], ["platformFee", "Platform fees"],
    ["pendingEarnings", "Available for withdrawal"], ["withdrawalRequestedEarnings", "Withdrawal requested"], ["settledEarnings", "Settled earnings"]
];

export default function OwnerEarnings() {
    const [earnings, setEarnings] = useState(null);
    const [payouts, setPayouts] = useState([]);
    const [error, setError] = useState("");
    const [message, setMessage] = useState("");
    const [busy, setBusy] = useState(false);

    async function load() {
        const [summary, history] = await Promise.all([api.get("/owner/earnings"), api.get("/owner/payouts/history")]);
        setEarnings(summary.data.earnings);
        setPayouts(history.data.payouts);
    }

    useEffect(() => {
        load().catch(error => setError(error.response?.data?.message || "Unable to load earnings."));
    }, []);

    async function withdraw() {
        setBusy(true);
        setError("");
        setMessage("");
        try {
            const { data } = await api.post("/owner/payouts/withdraw");
            setMessage(`Withdrawal requested for ${currency.format(data.payout.amount)}.`);
            await load();
        } catch (error) {
            setError(error.response?.data?.message || "Unable to request a withdrawal.");
        } finally {
            setBusy(false);
        }
    }

    return <>
        <header className="owner-heading"><div><h1>Earnings</h1><p>Review settlements and payout requests for your listings.</p></div></header>
        {error && <p className="notice error" role="alert">{error}</p>}
        {message && <p className="notice success" role="status">{message}</p>}
        {!earnings && !error && <p role="status">Loading earnings…</p>}
        {earnings && <>
            <div className="owner-metrics">{metrics.map(([key, title]) => <div className="owner-panel owner-metric" key={key}><span>{title}</span><strong>{currency.format(earnings[key])}</strong></div>)}</div>
            <section className="owner-panel"><h2>Booking ledger</h2>
                <p>Latest 100 captured payments. Earnings appear after checkout.</p>
                <div className="owner-table"><table>
                    <thead><tr>{["Booking","Paid","Refund","Fee","Earnings","Settlement","Reference"].map(text=><th key={text}>{text}</th>)}</tr></thead>
                    <tbody>{earnings.ledger?.map(row=><tr key={row.booking_id}>
                        <td>#{row.booking_id}</td><td>{currency.format(row.amount)}</td>
                        <td>{row.refund_status==="PROCESSED" ? currency.format(row.refunded) : row.refund_status.replaceAll("_"," ")}</td>
                        <td>{row.platform_fee == null ? "-" : currency.format(row.platform_fee)}</td>
                        <td>{row.owner_earning == null ? "-" : currency.format(row.owner_earning)}</td>
                        <td>{row.settlement || "-"}</td><td>{row.payout_reference || "-"}</td>
                    </tr>)}</tbody>
                </table></div>
            </section>
            <section className="owner-panel"><h2>Payout history</h2>
                <div className="owner-actions"><button type="button" className="primary" disabled={busy || earnings.pendingEarnings <= 0} onClick={withdraw}>{busy ? "Submitting…" : "Request withdrawal"}</button>
                    <p>Payout requests are simulated for the local demo.</p></div>
                {payouts.length === 0 ? <p>No payout requests yet.</p> : <div className="owner-table"><table>
                    <thead><tr><th>Requested</th><th>Amount</th><th>Status</th><th>Settlements</th><th>Reference</th></tr></thead>
                    <tbody>{payouts.map(payout => <tr key={payout.id}><td>{new Date(payout.created_at).toLocaleDateString()}</td>
                        <td>{currency.format(payout.amount)}</td><td>{payout.status}</td><td>{payout.settlement_count}</td><td>{payout.payout_reference || "—"}</td></tr>)}</tbody>
                </table></div>}
            </section>
        </>}
    </>;
}
