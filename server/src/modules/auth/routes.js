import express from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
// import { Owner } from "../../models/index.js";
import { Owner } from "../../models/Owner.js";
import { measureOperation } from "../../utils/performance.js";
const router = express.Router();

router.post("/api/auth/login", async (req, res, next) => {
  try {
    const email = String(req.body.email || "")
      .toLowerCase()
      .trim();
    const password = String(req.body.password || "");

    const owner = await measureOperation(req, "ownerLookupMs", () =>
      Owner.findOne({ email }),
    );
    if (!owner) {
      return res
        .status(401)
        .json({ message: "Email or password is incorrect." });
    }

    const isPasswordMatch = await measureOperation(
      req,
      "passwordVerifyMs",
      () => bcrypt.compare(password, owner.passwordHash),
    );

    if (!isPasswordMatch) {
      return res
        .status(401)
        .json({ message: "Email or password is incorrect." });
    }
    const token = await measureOperation(req, "jwtSignMs", () =>
      jwt.sign(
        { sub: owner._id.toString(), email: owner.email, name: owner.name },
        process.env.JWT_SECRET,
        { expiresIn: process.env.JWT_EXPIRES_IN || "12h" },
      ),
    );
    res.json({ token, owner: { name: owner.name, email: owner.email } });
  } catch (e) {
    next(e);
  }
});

export default router;
