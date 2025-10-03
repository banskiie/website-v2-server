import UAParser from "my-ua-parser"
import type { Request } from "express"

export const generateDeviceInfo = (req: Request) => {
  const ip = req.socket.remoteAddress
  const userAgent = req.headers["user-agent"] || "Unknown"
  const parser = new UAParser(userAgent)
  const browser = parser.getBrowser().name || "Unknown Browser"
  const os = parser.getOS().name || "Unknown OS"
  const device = parser.getDevice().type || "Desktop"

  return {
    ip,
    browser,
    os,
    device,
    userAgent,
  }
}

// Calculate cookie maxAge in ms
export const calculateMaxAge = (raw: string) => {
  const match = raw.match(/^(\d+)([smhd])$/)
  if (!match) throw new Error("Invalid JWT_REFRESH_TOKEN_EXPIRES_IN format")
  const [, value, unit] = match
  const multiplier = {
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
  }
  return parseInt(value as string) * multiplier[unit as keyof typeof multiplier]
}
