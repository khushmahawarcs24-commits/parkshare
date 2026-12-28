import { useEffect, useState } from "react";
import api from "../services/api";

export default function DigitalParkingPass({ id }) {
    const [pass, setPass] = useState(null);
    const [image, setImage] = useState("");
    const [error, setError] = useState("");
    useEffect(() => {
        const controller = new AbortController();
        api.get(`/bookings/${id}/pass`, { signal: controller.signal }).then(async ({ data }) => {
            if (controller.signal.aborted) return;
            setPass(data.pass);
            try {
                const { default: QR } = await import("qrcode");
                const url = await QR.toDataURL(data.pass.qr, { width: 288, margin: 3, errorCorrectionLevel: "M" });
                if (!controller.signal.aborted) setImage(url);
            } catch {
                if (!controller.signal.aborted) setError("The QR image could not load. You can still use the OTP.");
            }
        }).catch(error => {
            if (!controller.signal.aborted) setError(error.response?.data?.message || "Could not load your parking pass.");
        });
        return () => controller.abort();
    }, [id]);

    return <section className="booking-panel booking-pass">
        <h2>Digital Parking Pass</h2>
        {error && <p role="alert" className="notice error">{error}</p>}
        {!pass && !error && <p role="status">Loading parking pass…</p>}
        {pass && <div className="booking-pass-grid">
            <div>
                <dl><dt>Booking</dt><dd>#{pass.id}</dd><dt>Parking</dt><dd>{pass.parking_title}</dd>
                    <dt>Customer</dt><dd>{pass.customer_name}</dd><dt>Vehicle</dt><dd>{pass.vehicle_number || "Unavailable"}</dd>
                    <dt>Booked window</dt><dd>{pass.date} · {pass.start_time.slice(0, 5)}–{pass.end_time.slice(0, 5)}</dd></dl>
                <p>Entry OTP <strong className="booking-otp">{pass.otp}</strong></p>
            </div>
            <div>{image && <img className="booking-qr" src={image} alt="QR code for parking entry" />}
                <p>Show your QR code or OTP to the parking owner.</p></div>
        </div>}
    </section>;
}
