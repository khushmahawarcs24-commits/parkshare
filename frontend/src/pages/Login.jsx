import { useState } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import AccountPage from "../components/AccountPage";
import api from "../services/api";
import { dashboardPath, useSession } from "../services/session";

export default function Login() {
    const navigate = useNavigate();
    const { state } = useLocation();
    const { start } = useSession();
    const [email, setEmail] = useState(state?.email || "");
    const [error, setError] = useState("");
    const [loading, setLoading] = useState(false);

    async function submit(event) {
        event.preventDefault();
        const password = new FormData(event.currentTarget).get("password");
        setError("");
        setLoading(true);
        try {
            const { data } = await api.post("/auth/login", { email, password });
            start(data);
            const requested = state?.returnTo;
            const resumeBooking = requested && /^\/booking\/create\/\d+$/.test(requested.pathname);
            navigate(resumeBooking ? { pathname: requested.pathname, search: requested.search } : dashboardPath(data.user.role), { replace: true });
        } catch (failure) {
            setError(failure.response?.data?.message || "Unable to sign in. Please try again.");
        } finally {
            setLoading(false);
        }
    }

    return <AccountPage title="Welcome back" description="Sign in to your ParkShare account.">
        {state?.message && <p className="notice success" role="status">{state.message}</p>}
        <form onSubmit={submit}>
            <label>Email<input name="email" type="email" autoComplete="username" value={email} onChange={e => setEmail(e.target.value)} required /></label>
            <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
            {error && <p className="notice error" role="alert">{error}</p>}
            <button className="primary" disabled={loading}>{loading ? "Signing in…" : "Sign in"}</button>
        </form>
        <div className="account-links">
            <Link to="/forgot-password" state={{ email }}>Forgot password?</Link>
            <Link to="/register">Create an account</Link>
        </div>
    </AccountPage>;
}
