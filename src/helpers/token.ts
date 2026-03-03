import jwt, { type JwtPayload } from "jsonwebtoken"
import User from "../models/user.model.js"
import { JWT_ACCESS_SECRET, JWT_REFRESH_SECRET } from "../conf/env.js"
import { GraphQLError } from "graphql"
import type { IUser } from "../types/user.interface.js"
import type { Request } from "express"

export const checkRefreshToken = async (
  refreshToken?: string,
  sub?: string,
): Promise<void> => {
  if (!JWT_REFRESH_SECRET)
    throw new Error(
      "Please define the JWT_REFRESH_SECRET environment variable inside your environment.",
    )
  if (!refreshToken) {
    throw new GraphQLError("Invalid refresh token", {
      extensions: { code: "INVALID_REFRESH_TOKEN" },
    })
  }

  try {
    jwt.verify(refreshToken, JWT_REFRESH_SECRET) as JwtPayload
  } catch (error: any) {
    console.error(error)
    if (error.name === "TokenExpiredError") {
      await User.updateOne(
        { _id: sub, "devices.refreshToken": refreshToken },
        {
          $set: {
            "devices.$.refreshToken": null,
            "devices.$.lastLogout": new Date(),
          },
        },
      )

      throw new GraphQLError("Refresh token expired", {
        extensions: { code: "REFRESH_TOKEN_EXPIRED" },
      })
    }
    throw error
  }
}

export const checkAccessToken = async (
  accessToken?: string,
  req?: Request,
): Promise<IUser> => {
  if (!accessToken) {
    throw new GraphQLError("No token provided", {
      extensions: { code: "INVALID_ACCESS_TOKEN" },
    })
  }
  try {
    // console.log("Checking Access Token Validity...")
    const user = await User.findById(
      (jwt.decode(accessToken) as JwtPayload)?.sub,
    )
    if (!user)
      throw new GraphQLError("No token provided", {
        extensions: { code: "INVALID_ACCESS_TOKEN" },
      })

    const device = user?.devices.find(
      (device, index) =>
        // req ? device.ip === req.socket.remoteAddress : false,
        index == 0,
    )

    // console.log(device)

    if (!device || !device.refreshToken) {
      throw new GraphQLError("Device not recognized", {
        extensions: { code: "DEVICE_NOT_RECOGNIZED" },
      })
    }

    await checkRefreshToken(device?.refreshToken, user?._id.toString())

    // Verify token
    jwt.verify(accessToken, JWT_ACCESS_SECRET!) as JwtPayload
    return user
  } catch (error: any) {
    console.error(error)
    if (error.name === "TokenExpiredError") {
      throw new GraphQLError("Access token expired", {
        extensions: { code: "ACCESS_TOKEN_EXPIRED" },
      })
    }
    throw error
  }
}
