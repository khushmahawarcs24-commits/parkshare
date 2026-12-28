
import { useEffect, useState } from "react";
import api from "../services/api";

function AdminTrustSafety() {
    const [reports, setReports] = useState([]);
    const [suspensions, setSuspensions] = useState([]);
    const [loading, setLoading] = useState(true);
    const [processing, setProcessing] = useState(null);
    const [error, setError] = useState("");
    const [message, setMessage] = useState("");

    const fetchTrustSafetyData = async () => {
        setLoading(true);
        setError("");

        try {
            const [reportsResponse, suspensionsResponse] =
                await Promise.all([
                    api.get("/admin/reports"),
                    api.get("/admin/suspensions/pending")
                ]);

            setReports(reportsResponse.data.reports || []);
            setSuspensions(suspensionsResponse.data.suspensions || []);

        } catch (err) {
            setError(
                err.response?.data?.message ||
                "Unable to load Trust & Safety data."
            );
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        fetchTrustSafetyData();
    }, []);

    const reviewReport = async (reportId, action) => {
        const adminNotes = window.prompt(
            action === "confirm"
                ? "Enter reason for confirming this violation:"
                : "Enter reason for dismissing this report:"
        );

        if (adminNotes === null) return;

        if (!adminNotes.trim()) {
            setError("Admin notes are required.");
            return;
        }

        if (!window.confirm(`Are you sure you want to ${action} this report?`)) {
            return;
        }

        setProcessing(`report-${reportId}`);
        setError("");
        setMessage("");

        try {
            const response = await api.patch(
                `/admin/reports/${reportId}/review`,
                {
                    action,
                    severity: "MEDIUM",
                    adminNotes
                }
            );

            setMessage(response.data.message);
            await fetchTrustSafetyData();

        } catch (err) {
            setError(
                err.response?.data?.message ||
                "Unable to review report."
            );
        } finally {
            setProcessing(null);
        }
    };

    const reviewSuspension = async (suspensionId, action) => {
        if (
            !window.confirm(
                `Are you sure you want to ${action} this suspension request?`
            )
        ) {
            return;
        }

        setProcessing(`suspension-${suspensionId}`);
        setError("");
        setMessage("");

        try {
            const response = await api.patch(
                `/admin/suspensions/${suspensionId}/review`,
                { action }
            );

            setMessage(response.data.message);
            await fetchTrustSafetyData();

        } catch (err) {
            setError(
                err.response?.data?.message ||
                "Unable to review suspension."
            );
        } finally {
            setProcessing(null);
        }
    };

    if (loading) {
        return <p>Loading Trust & Safety data...</p>;
    }

    return (
        <section style={{ marginTop: "40px" }}>
            <h2>Trust & Safety Management</h2>

            <p>
                Review user complaints and manage suspension requests.
            </p>

            <button type="button" onClick={fetchTrustSafetyData}>
                Refresh Trust & Safety
            </button>

            {error && (
                <p role="alert" style={{ color: "crimson" }}>
                    {error}
                </p>
            )}

            {message && (
                <p role="status" style={{ color: "green" }}>
                    {message}
                </p>
            )}

            {/* USER REPORTS */}
            <div style={{ marginTop: "25px" }}>
                <h3>User Reports ({reports.length})</h3>

                {reports.length === 0 ? (
                    <p>No user reports found.</p>
                ) : (
                    <div style={{
                        display: "grid",
                        gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
                        gap: "16px"
                    }}>
                        {reports.map((report) => (
                            <article
                                key={report.id}
                                style={{
                                    border: "1px solid #ccc",
                                    borderRadius: "10px",
                                    padding: "16px"
                                }}
                            >
                                <h4>Report #{report.id}</h4>

                                <p>
                                    <strong>Reporter:</strong>{" "}
                                    {report.reporter_name ||
                                        report.reporter_email ||
                                        report.reporter_id}
                                </p>

                                <p>
                                    <strong>Reported User:</strong>{" "}
                                    {report.reported_user_name ||
                                        report.reported_user_email ||
                                        report.reported_user_id}
                                </p>

                                <p>
                                    <strong>Booking ID:</strong>{" "}
                                    {report.booking_id}
                                </p>

                                <p>
                                    <strong>Category:</strong>{" "}
                                    {report.category}
                                </p>

                                <p>
                                    <strong>Description:</strong>
                                </p>

                                <p>{report.description}</p>

                                <p>
                                    <strong>Status:</strong>{" "}
                                    {report.status}
                                </p>

                                <p>
                                    <strong>Submitted:</strong>{" "}
                                    {report.created_at
                                        ? new Date(report.created_at).toLocaleString()
                                        : "-"}
                                </p>

                                {Array.isArray(report.evidence_urls) &&
                                    report.evidence_urls.length > 0 && (
                                        <div>
                                            <strong>Evidence:</strong>
                                            {report.evidence_urls.map((url, index) => (
                                                <p key={index}>
                                                    <a
                                                        href={url}
                                                        target="_blank"
                                                        rel="noreferrer"
                                                    >
                                                        View Evidence {index + 1}
                                                    </a>
                                                </p>
                                            ))}
                                        </div>
                                    )}

                                {["PENDING", "UNDER_REVIEW"].includes(
                                    report.status
                                ) && (
                                    <div style={{
                                        display: "flex",
                                        gap: "8px",
                                        flexWrap: "wrap"
                                    }}>
                                        <button
                                            type="button"
                                            disabled={processing !== null}
                                            onClick={() =>
                                                reviewReport(report.id, "confirm")
                                            }
                                        >
                                            {processing === `report-${report.id}`
                                                ? "Please wait..."
                                                : "Confirm Violation"}
                                        </button>

                                        <button
                                            type="button"
                                            disabled={processing !== null}
                                            onClick={() =>
                                                reviewReport(report.id, "dismiss")
                                            }
                                        >
                                            Dismiss
                                        </button>
                                    </div>
                                )}
                            </article>
                        ))}
                    </div>
                )}
            </div>

            {/* SUSPENSION REQUESTS */}
            <div style={{ marginTop: "40px" }}>
                <h3>
                    Pending Suspension Requests ({suspensions.length})
                </h3>

                {suspensions.length === 0 ? (
                    <p>No pending suspension requests.</p>
                ) : (
                    <div style={{
                        display: "grid",
                        gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))",
                        gap: "16px"
                    }}>
                        {suspensions.map((suspension) => (
                            <article
                                key={suspension.suspension_id}
                                style={{
                                    border: "1px solid #ccc",
                                    borderRadius: "10px",
                                    padding: "16px"
                                }}
                            >
                                <h4>
                                    Suspension #{suspension.suspension_id}
                                </h4>

                                <p>
                                    <strong>User:</strong>{" "}
                                    {suspension.name}
                                </p>

                                <p>
                                    <strong>Email:</strong>{" "}
                                    {suspension.email}
                                </p>

                                <p>
                                    <strong>Role:</strong>{" "}
                                    {suspension.role}
                                </p>

                                <p>
                                    <strong>Confirmed Strikes:</strong>{" "}
                                    {suspension.total_strikes}
                                </p>

                                <p>
                                    <strong>Reason:</strong>{" "}
                                    {suspension.reason}
                                </p>

                                <p>
                                    <strong>Account Status:</strong>{" "}
                                    {suspension.account_status}
                                </p>

                                <div style={{
                                    display: "flex",
                                    gap: "8px",
                                    flexWrap: "wrap"
                                }}>
                                    <button
                                        type="button"
                                        disabled={processing !== null}
                                        onClick={() =>
                                            reviewSuspension(
                                                suspension.suspension_id,
                                                "approve"
                                            )
                                        }
                                    >
                                        {processing === `suspension-${suspension.suspension_id}`
                                            ? "Please wait..."
                                            : "Approve Suspension"}
                                    </button>

                                    <button
                                        type="button"
                                        disabled={processing !== null}
                                        onClick={() =>
                                            reviewSuspension(
                                                suspension.suspension_id,
                                                "reject"
                                            )
                                        }
                                    >
                                        Reject
                                    </button>
                                </div>
                            </article>
                        ))}
                    </div>
                )}
            </div>
        </section>
    );
}

export default AdminTrustSafety;
