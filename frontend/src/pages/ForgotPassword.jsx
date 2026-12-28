import { useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import AccountPage from "../components/AccountPage";
import api from "../services/api";

export default function ForgotPassword() {
    const { state } = useLocation();
    const navigate = useNavigate();
    const [email, setEmail] = useState(state?.email || "");
    const [codeRequested, setCodeRequested] = useState(false);
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState("");

    async function submit(event) {
        event.preventDefault();
        const fields = new FormData(event.currentTarget);
        const newPassword = fields.get("newPassword");
        setError("");
        if (codeRequested && newPassword !== fields.get("confirmPassword")) {
            setError("The passwords do not match.");
            return;
        }
        setLoading(true);
        try {
            if (codeRequested) {
                await api.post("/auth/reset-password", { email, otp: fields.get("otp"), newPassword });
                navigate("/login", { replace: true, state: { email, message: "Password reset. Sign in with your new password." } });
            } else {
                await api.post("/auth/forgot-password", { email });
                setCodeRequested(true);
            }
        } catch (failure) {
            setError(failure.response?.data?.message || "Unable to reset the password. Try again.");
        } finally {
            setLoading(false);
        }
    }

    return <AccountPage title="Reset your password" description="Use the email associated with your ParkShare account.">
        <form onSubmit={submit} key={String(codeRequested)}>
            <label>Email<input type="email" value={email} onChange={e => setEmail(e.target.value)} readOnly={codeRequested} required /></label>
            {codeRequested && <>
                <p className="notice success" role="status">If the account exists, a reset code was generated. For the local demo, check the backend terminal.</p>
                <label>Verification code<input name="otp" autoComplete="one-time-code" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} required /></label>
                <label>New password<input name="newPassword" type="password" autoComplete="new-password" minLength={8} required /></label>
                <label>Confirm new password<input name="confirmPassword" type="password" autoComplete="new-password" minLength={8} required /></label>
            </>}
            {error && <p className="notice error" role="alert">{error}</p>}
            <button className="primary" disabled={loading}>{loading ? "Please wait…" : codeRequested ? "Reset password" : "Request reset code"}</button>
        </form>
        <div className="account-links"><Link to="/login">Back to sign in</Link>
            {codeRequested && <button className="text-button" onClick={() => { setCodeRequested(false); setError(""); }}>Use a different email</button>}
        </div>
    </AccountPage>;
}
