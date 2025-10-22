import { config } from "dotenv"

config({ path: `.env.${process.env.NODE_ENV || "development"}` })

export const {
  MONGODB_URI,
  PORT,
  NODE_ENV,
  IP_ADDRESS,
  JWT_ACCESS_SECRET,
  JWT_REFRESH_SECRET,
  JWT_ACCESS_TOKEN_EXPIRES_IN,
  JWT_REFRESH_TOKEN_EXPIRES_IN,
  CLIENT_URL,
  SERVER_URL,
  PAYMONGO_TEST_API_KEY,
} = process.env

console.log(
  `${
    process.env.NODE_ENV === "development" ? "💻 Development" : "⚒️ Production"
  } environment loaded...`
)
