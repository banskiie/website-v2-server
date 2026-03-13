import User from "../../models/user.model.js"
import jwt, { type JwtPayload } from "jsonwebtoken"
import { GraphQLError } from "graphql"
import { SignInSchema } from "../../validators/auth.validator.js"
import {
  JWT_ACCESS_SECRET,
  JWT_REFRESH_SECRET,
  JWT_ACCESS_TOKEN_EXPIRES_IN,
  JWT_REFRESH_TOKEN_EXPIRES_IN,
} from "../../conf/env.js"
import type { IContext } from "../../types/shared.interface.js"
import { compose, validateAuth, validateInput } from "../../helpers/validate.js"
import { fromUnixTime } from "date-fns"
import { calculateMaxAge, generateDeviceInfo } from "../../helpers/device.js"
import type { IUser } from "../../types/user.interface.js"

export default {
  Query: {
    me: compose(validateAuth())(async (_: any, __: any, ctx: IContext) => {
      try {
        const user = await User.findById(ctx.user._id)
        if (!user)
          throw new GraphQLError("User not found", {
            extensions: { code: "NOT_FOUND" },
          })
        return user
      } catch (error) {
        throw error
      }
    }),
  },
  Mutation: {
    signIn: compose(
      validateAuth({
        requireSignIn: false,
      }),
      validateInput(SignInSchema),
    )(
      async (
        _: any,
        args: { username: string; password: string; rememberMe: boolean },
        ctx: IContext,
      ) => {
        try {
          let user: IUser | null

          user = await User.findOne({
            username: args.username,
          })
          if (!user) {
            throw new GraphQLError("User not found.", {
              extensions: { code: "NOT_FOUND" },
            })
          }

          const inactiveUser = await User.findOne({
            username: args.username,
            isActive: false,
          })
          if (inactiveUser) {
            throw new GraphQLError("User is inactive.", {
              extensions: { code: "NOT_FOUND" },
            })
          }

          // Generate refresh token (longer lived)
          // Lifetime depends on rememberMe
          const refreshToken = (jwt as any).sign(
            {
              sub: user._id,
              username: user.username,
              role: user.role,
            },
            JWT_REFRESH_SECRET!,
            {
              expiresIn: args.rememberMe ? JWT_REFRESH_TOKEN_EXPIRES_IN! : "1d", // 1 day if not remembered
            },
          )

          // Generate access token (short lived)
          const accessToken = (jwt as any).sign(
            {
              sub: user._id,
              username: user.username,
              role: user.role,
              refreshToken,
            },
            JWT_ACCESS_SECRET!,
            { expiresIn: JWT_ACCESS_TOKEN_EXPIRES_IN! },
          )

          // Prepare device info with refresh token
          const device = {
            ...generateDeviceInfo(ctx.req),
            refreshToken,
            lastLogin: new Date(),
          }

          // console.log(device.ip)

          // Store refresh token in database
          const existingDevice = user.devices.find(
            (dev: any) => dev.ip === device.ip,
          )

          if (existingDevice) {
            user = await User.findByIdAndUpdate(
              user._id,
              {
                $set: {
                  "devices.$[elem]": {
                    ...device,
                    lastLogout: existingDevice.lastLogout,
                  },
                },
              },
              {
                new: true,
                arrayFilters: [{ "elem.ip": device.ip }],
              },
            )
          } else {
            user = await User.findByIdAndUpdate(
              user._id,
              {
                $push: {
                  devices: device,
                },
              },
              {
                new: true,
              },
            )
          }

          // Store tokens in cookies
          // ctx.res.cookie("refreshToken", refreshToken, {
          //   httpOnly: true,
          //   secure: true,
          //   sameSite: "lax",
          //   path: "/",
          //   maxAge: args.rememberMe
          //     ? calculateMaxAge(JWT_REFRESH_TOKEN_EXPIRES_IN!)
          //     : undefined,
          // })
          ctx.res.cookie("refreshToken", refreshToken, {
            httpOnly: true,
            secure: true,
            sameSite: "none",
            path: "/",
            maxAge: args.rememberMe
              ? calculateMaxAge(JWT_REFRESH_TOKEN_EXPIRES_IN!)
              : undefined,
          })

          ctx.res.cookie("accessToken", accessToken, {
            httpOnly: true,
            secure: true,
            sameSite: "none",
            path: "/",
            maxAge: calculateMaxAge(
              args.rememberMe ? JWT_ACCESS_TOKEN_EXPIRES_IN! : "1d",
            ),
          })

          // console.log("here")

          return {
            ok: true,
            message: "User signed in successfully",
            data: {
              refreshToken,
              accessToken,
              user,
            },
          }
        } catch (error: any) {
          console.error(error)
          throw new GraphQLError(error.message, {
            extensions: { code: "INVALID_CREDENTIALS" },
          })
        }
      },
    ),
    signOut: compose(validateAuth())(
      async (_: any, args: { token: string }, ctx: IContext) => {
        try {
          const decoded = jwt.verify(
            args?.token,
            JWT_ACCESS_SECRET!,
          ) as JwtPayload
          const refreshToken = decoded?.refreshToken
          await User.updateOne(
            { _id: ctx.user._id, "devices.refreshToken": refreshToken },
            {
              $set: {
                "devices.$.refreshToken": null,
                "devices.$.lastLogout": new Date(),
              },
            },
          )
          ctx.res.clearCookie("refreshToken", {
            httpOnly: true,
            secure: true,
            sameSite: "none",
            path: "/", // 🔥 VERY IMPORTANT
          })
          ctx.res.clearCookie("accessToken", {
            httpOnly: true,
            secure: true,
            sameSite: "none",
            path: "/", // 🔥 VERY IMPORTANT
          })
          return { ok: true, message: "Logged out successfully" }
        } catch (error) {
          throw error
        }
      },
    ),
    refreshToken: compose(validateAuth({ requireSignIn: false }))(
      async (_: any, params: { token: string }, ctx: IContext) => {
        const decoded = jwt.decode(params.token) as JwtPayload
        if (!decoded)
          throw new GraphQLError("Invalid access token", {
            extensions: { code: "INVALID_ACCESS_TOKEN" },
          })

        const expiry = fromUnixTime(decoded?.exp as number)
        const now = new Date()

        if (now >= expiry) {
          const user = await User.findById(decoded.sub)
          if (!user)
            throw new GraphQLError("User not found", {
              extensions: { code: "NOT_FOUND" },
            })

          const newAccessToken = (jwt as any).sign(
            {
              sub: user._id,
              username: user.username,
              role: user.role,
            },
            JWT_ACCESS_SECRET,
            { expiresIn: JWT_ACCESS_TOKEN_EXPIRES_IN },
          )
          return {
            ok: true,
            message: "Access token refreshed",
            data: {
              accessToken: newAccessToken,
            },
          }
        }

        return {
          ok: true,
          message: "Access token still active",
          data: {
            accessToken: params.token,
          },
        }
      },
    ),
  },
}
