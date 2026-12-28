
import { useState } from "react";
import { useNavigate } from "react-router-dom";
import api from "../services/api";
import AccountPage from "../components/AccountPage";

function Register() {
    const navigate = useNavigate();

    const [formData, setFormData] = useState({
        name: "",
        email: "",
        phone: "",
        password: "",
        role: "seeker",
    });

    const [loading, setLoading] = useState(false);
    const [message, setMessage] = useState("");
    const [error, setError] = useState("");

    // OTP states
    const [showOTP, setShowOTP] = useState(false);
    const [userId, setUserId] = useState(null);
    const [otp, setOtp] = useState("");
    const [devOtp, setDevOtp] = useState("");
    const [otpLoading, setOtpLoading] = useState(false);
    const [otpError, setOtpError] = useState("");
    const [otpMessage, setOtpMessage] = useState("");

    const handleChange = (e) => {
        setFormData({
            ...formData,
            [e.target.name]: e.target.value,
        });
    };

    // Registration
    const handleSubmit = async (e) => {
        e.preventDefault();

        setLoading(true);
        setError("");
        setMessage("");

        try {
            const response = await api.post(
                "/auth/register",
                formData
            );

            setUserId(response.data.userId);
            setDevOtp(response.data.devOtp || "");
            setShowOTP(true);

            setMessage(response.data.message);

        } catch (error) {
            setError(
                error.response?.data?.message ||
                "Registration failed. Please try again."
            );
        } finally {
            setLoading(false);
        }
    };

    // Verify OTP
    const handleVerifyOTP = async (e) => {
        e.preventDefault();

        setOtpLoading(true);
        setOtpError("");
        setOtpMessage("");

        try {
            const response = await api.post(
                "/auth/verify-account",
                {
                    userId,
                    otp,
                }
            );

            setOtpMessage(
                response.data.message ||
                "Mobile number verified successfully!"
            );

            navigate("/login", { replace: true, state: {
                email: formData.email,
                message: "Account verified. Sign in to get started."
            } });

        } catch (error) {
            setOtpError(
                error.response?.data?.message ||
                "OTP verification failed."
            );
        } finally {
            setOtpLoading(false);
        }
    };

    // Resend code
    const handleResendOTP = async () => {
        setOtpLoading(true);
        setOtpError("");
        setOtpMessage("");
        setOtp("");

        try {
            const response = await api.post(
                "/auth/resend-otp",
                { userId, password: formData.password }
            );

            setDevOtp(response.data.devOtp || "");

            setOtpMessage(
                "New code generated. Use the latest code."
            );

        } catch (error) {
            setOtpError(
                error.response?.data?.message ||
                "Unable to resend OTP."
            );
        } finally {
            setOtpLoading(false);
        }
    };

    return (
        <AccountPage title="Create your account" description="Find a place to park or list a parking space of your own.">

            <form onSubmit={handleSubmit}>
                <div>
                    <label htmlFor="name">Name</label>
                    <input
                        type="text"
                        id="name" name="name" minLength={2} maxLength={100} autoComplete="name"
                        value={formData.name}
                        onChange={handleChange}
                        placeholder="Enter your name"
                        required
                    />
                </div>

                <div>
                    <label htmlFor="email">Email</label>
                    <input
                        type="email"
                        id="email" name="email"
                        value={formData.email}
                        onChange={handleChange}
                        placeholder="Enter your email" autoComplete="email"
                        required
                    />
                </div>

                <div>
                    <label htmlFor="phone">Phone</label>
                    <input
                        type="tel"
                        id="phone" name="phone"
                        value={formData.phone}
                        onChange={handleChange}
                        placeholder="Enter phone number" autoComplete="tel"
                        required
                    />
                </div>

                <div>
                    <label htmlFor="password">Password</label>
                    <input
                        type="password"
                        id="password" name="password" minLength={8} autoComplete="new-password"
                        value={formData.password}
                        onChange={handleChange}
                        placeholder="Create password"
                        required
                    />
                </div>

                <div>
                    <label htmlFor="role">Account type</label>

                    <select
                        id="role" name="role"
                        value={formData.role}
                        onChange={handleChange}
                    >
                        <option value="seeker">Parking Seeker</option>
                        <option value="owner">Parking Owner</option>
                    </select>
                </div>

                {error && <p className="notice error" role="alert">{error}</p>}
                {message && <p>{message}</p>}

                <button className="primary" type="submit" disabled={loading}>
                    {loading ? "Creating account..." : "Register"}
                </button>
            </form>

            <p>
                Already have an account?{" "}
                <button
                    type="button"
                    onClick={() => navigate("/login")}
                >
                    Login
                </button>
            </p>

            {/* OTP Modal */}
            {showOTP && (
                <div style={{
                    position: "fixed",
                    inset: 0,
                    background: "rgba(0,0,0,0.7)",
                    display: "flex",
                    justifyContent: "center",
                    alignItems: "center",
                    zIndex: 1000,
                    padding: "20px"
                }}>
                    <div style={{
                        background: "white",
                        color: "#1c1c1e",
                        padding: "30px",
                        borderRadius: "12px",
                        width: "100%",
                        maxWidth: "400px",
                        textAlign: "center"
                    }}>
                        <h2>Verify Your Mobile Number</h2>

                        <p>
                            Enter the OTP to verify your
                            ParkShare account.
                        </p>

                        <p style={{ color: "#777" }}>
                            Mobile: {formData.phone}
                        </p>

                        {/* Demo OTP */}
                        {!devOtp && <p>Use Resend code for a fresh verification code.</p>}
                        {devOtp && (
                            <div style={{
                                background: "#e8f5e9",
                                padding: "15px",
                                borderRadius: "8px",
                                margin: "20px 0"
                            }}>
                                <p>Your Demo OTP</p>
                                <h1 style={{
                                    letterSpacing: "8px",
                                    color: "#198754"
                                }}>
                                    {devOtp}
                                </h1>
                                <small>Valid for 5 minutes</small>
                            </div>
                        )}

                        <form onSubmit={handleVerifyOTP}>
                            <input
                                type="text"
                                value={otp}
                                onChange={(e) =>
                                    setOtp(
                                        e.target.value
                                            .replace(/\D/g, "")
                                            .slice(0, 6)
                                    )
                                }
                                placeholder="Enter 6-digit OTP"
                                maxLength={6}
                                required
                                style={{
                                    width: "100%",
                                    padding: "12px",
                                    boxSizing: "border-box",
                                    textAlign: "center",
                                    fontSize: "20px",
                                    letterSpacing: "8px",
                                    marginBottom: "15px"
                                }}
                            />

                            {otpError && (
                                <p style={{ color: "red" }}>
                                    {otpError}
                                </p>
                            )}

                            {otpMessage && (
                                <p style={{ color: "green" }}>
                                    {otpMessage}
                                </p>
                            )}

                            <button
                                type="submit"
                                disabled={otpLoading || otp.length !== 6}
                            >
                                {otpLoading
                                    ? "Verifying..."
                                    : "Verify OTP"}
                            </button>
                        </form>

                        <div style={{ marginTop: "15px" }}>
                            <button
                                type="button"
                                onClick={handleResendOTP}
                                disabled={otpLoading}
                            >
                                Resend code
                            </button>
                        </div>
                    </div>
                </div>
            )}
        </AccountPage>
    );
}

export default Register;
