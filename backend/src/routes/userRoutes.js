const express = require("express");
const { getMe, updateMe, verifyUser, changeRole} = require("../controllers/userController");
const { changePassword } = require("../controllers/authController");
const authenticate = require("../middleware/authMiddleware");
const authorizeRoles = require("../middleware/roleMiddleware");
const router = express.Router();
router.patch("/change-password", authenticate, changePassword);
router.post("/phone", authenticate, require("../controllers/phoneChange"));
router.get("/me", authenticate, getMe);

router.patch("/me", authenticate, updateMe);
router.patch(
    "/change-role",
    authenticate,
    changeRole
);

router.patch(
    "/:id/verify",
    authenticate,
    authorizeRoles("admin"),
    verifyUser
);

module.exports = router;