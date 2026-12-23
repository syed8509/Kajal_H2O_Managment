import "dotenv/config";
export const env = {
  port: Number(process.env.PORT || 5000),
  clientOrigins: process.env.CLIENT_ORIGIN
    ? process.env.CLIENT_ORIGIN.split(",").map((s) => s.trim())
    : ["http://localhost:5173"],
  mongoUri: process.env.MONGODB_URI,
  jwtSecret: process.env.JWT_SECRET,
};
