import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import api from "../services/api";
import "./booking.css";

const openStatuses = ["PENDING_PAYMENT", "CONFIRMED", "ACTIVE", "CANCELLATION_PENDING"];

function MyBookings() {
    const navigate = useNavigate();
    const [past, setPast] = useState(false);

    const [bookings, setBookings] = useState([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState("");
    const [reviewBookingId, setReviewBookingId] = useState(null);
    const [cancellingId, setCancellingId] = useState(null);
const [cancelMessage, setCancelMessage] = useState("");
const [reviewForm, setReviewForm] = useState({
    rating: 5,
    comment: "",
});

const [reviewMessage, setReviewMessage] = useState("");
const [reviewError, setReviewError] = useState("");
const [reviewSaving, setReviewSaving] = useState(false);
    useEffect(() => {
        const fetchBookings = async () => {
            try {
                const response = await api.get("/bookings/my");

                setBookings(response.data.bookings || []);
            } catch (error) {
                setError(
                    error.response?.data?.message ||
                    "Unable to load your bookings."
                );
            } finally {
                setLoading(false);
            }
        };

        fetchBookings();
    }, []);
const handleCancelBooking = async (bookingId) => {
    const confirmed = window.confirm(
        "Are you sure you want to cancel this booking?"
    );

    if (!confirmed) {
        return;
    }

    setCancellingId(bookingId);
    setCancelMessage("");

    try {
        const response = await api.patch(
            `/bookings/${bookingId}/cancel`
        );

        setBookings((prevBookings) =>
            prevBookings.map((booking) =>
                booking.id === bookingId
                    ? {
                          ...booking,
                          status: response.data.booking.status,
                          can_cancel: false,
                          refund_status: response.data.refundStatus,
                      }
                    : booking
            )
        );

        setCancelMessage(response.data.message);
        setPast(true);
    } catch (error) {
        setCancelMessage(
            error.response?.data?.message ||
            "Unable to cancel booking."
        );
    } finally {
        setCancellingId(null);
    }
};

    const handleReviewSubmit = async (bookingId) => {
    setReviewSaving(true);
    setReviewError("");
    setReviewMessage("");

    try {
        await api.post("/reviews", {
            bookingId: bookingId,
            rating: Number(reviewForm.rating),
            comment: reviewForm.comment,
        });

        setReviewMessage(
            "Review submitted successfully."
        );

        setReviewBookingId(null);

        setReviewForm({
            rating: 5,
            comment: "",
        });
    } catch (error) {
        setReviewError(
            error.response?.data?.message ||
            "Unable to submit review."
        );
    } finally {
        setReviewSaving(false);
    }
};
    if (loading) {
        return <h2>Loading your bookings...</h2>;
    }

    if (error) {
        return <p>{error}</p>;
    }

    const visible = bookings.filter(booking => openStatuses.includes(booking.status) !== past);
    return (
        <main className="booking-page">
            <h1>My bookings</h1>
            <div className="booking-tabs" aria-label="Booking history filters">
                <button type="button" className="owner-secondary" aria-pressed={!past} onClick={() => setPast(false)}>Upcoming bookings</button>
                <button type="button" className="owner-secondary" aria-pressed={past} onClick={() => setPast(true)}>Past bookings</button>
            </div>
            {cancelMessage && (
    <p>{cancelMessage}</p>
)}
            {visible.length === 0 ? (
                <p>{past ? "No past bookings." : "No upcoming bookings."}</p>
            ) : (
                visible.map((booking) => (
                    <div className="booking-panel" key={booking.id}>
                        <h3>
                            Booking #{booking.id}
                        </h3>

                        <p>
                            <strong>Parking:</strong>{" "}
                            {booking.parking_title}
                        </p>

                        <p>
                            <strong>Date:</strong>{" "}
                            {booking.date}
                        </p>

                        <p>
                            <strong>Time:</strong>{" "}
                            {booking.start_time} -{" "}
                            {booking.end_time}
                        </p>

                        <p>
                            <strong>Amount:</strong>{" "}
                            ₹{booking.amount}
                        </p>

                        <p>
                            <strong>Status:</strong>{" "}
                            {booking.status.replaceAll("_", " ")}
                        </p>
                        <p><strong>Payment:</strong> {booking.payment_status}
                            {booking.refund_status && booking.refund_status !== "NOT_REQUESTED" && ` · Refund ${booking.refund_status.toLowerCase()}`}</p>

                        {booking.vehicle_number && (
                            <p>
                                <strong>Vehicle:</strong>{" "}
                                {booking.vehicle_number}
                            </p>
                        )}
                        {booking.status === "PENDING_PAYMENT" && (
    <button
        type="button"
        onClick={() =>
            navigate(`/payment/${booking.id}`)
        }
    >
        Pay Now
    </button>
)}
                        <button
                            type="button"
                            onClick={() =>
                                navigate(`/booking/${booking.id}`)
                            }
                        >
                            View Booking
                        </button>

                        {booking.can_cancel && (
    <button
        type="button"
        onClick={() =>
            handleCancelBooking(booking.id)
        }
        disabled={cancellingId === booking.id}
    >
        {cancellingId === booking.id
            ? "Cancelling..."
            : "Cancel Booking"}
    </button>
)}
                        {booking.status === "COMPLETED" && (
    <button
        type="button"
        onClick={() => {
            setReviewBookingId(booking.id);
            setReviewMessage("");
            setReviewError("");
        }}
    >
        Write Review
    </button>
)}

{reviewBookingId === booking.id && (
    <div>
        <h4>Write Your Review</h4>

        <label>Rating</label>

        <select
            value={reviewForm.rating}
            onChange={(e) =>
                setReviewForm({
                    ...reviewForm,
                    rating: e.target.value,
                })
            }
        >
            <option value="5">⭐⭐⭐⭐⭐ 5</option>
            <option value="4">⭐⭐⭐⭐ 4</option>
            <option value="3">⭐⭐⭐ 3</option>
            <option value="2">⭐⭐ 2</option>
            <option value="1">⭐ 1</option>
        </select>

        <br />
        <br />

        <label>Comment</label>

        <br />

        <textarea
            value={reviewForm.comment}
            onChange={(e) =>
                setReviewForm({
                    ...reviewForm,
                    comment: e.target.value,
                })
            }
            placeholder="How was your parking experience?"
            rows="4"
            cols="40"
        />

        <br />
        <br />

        {reviewError && (
            <p>{reviewError}</p>
        )}

        {reviewMessage && (
            <p>{reviewMessage}</p>
        )}

        <button
            type="button"
            onClick={() =>
                handleReviewSubmit(booking.id)
            }
            disabled={reviewSaving}
        >
            {reviewSaving
                ? "Submitting..."
                : "Submit Review"}
        </button>

        <button
            type="button"
            onClick={() => {
                setReviewBookingId(null);
                setReviewError("");
                setReviewMessage("");
            }}
        >
            Cancel
        </button>
    </div>
)}

                        <hr />
                    </div>
                ))
            )}
        </main>
    );
}

export default MyBookings;