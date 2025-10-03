import mongoose from "mongoose"
import { MONGODB_URI } from "../conf/env.js"

// Connect to Database
const connectDB = async () => {
  if (!MONGODB_URI)
    throw new Error(
      "Please define the MONGODB_URI environment variable inside .env.<development/production>.local"
    )
  try {
    await mongoose.connect(MONGODB_URI, {
      appName: "websiteV2",
      dbName: "websiteV2",
    })
    console.log("🍃 MongoDB connected...")
  } catch (error) {
    console.error("Error connecting to database: ", error)
    process.exit(1)
  }
}

export default connectDB
