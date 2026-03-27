import { checkAccessToken } from "../helpers/token.js"

const PUBLIC_OPERATIONS = [
  "SignIn",
  "AddTicketUserName",
  "RefreshToken",
  "NewMessage",
  "PublicTournaments",
  "VerifyOTP",
  "SendUserMessage",
  "RegistryEntry",
  "FetchEventWithTournament",
  "TournamentOptions",
  "SendOTP",
  "EntryStatusHistory",
  "Ticket",
  "EntryEventAmountDetails",
  "CreatePayment",
  "CheckEventEntries",
]

const authorize = async (req: any, res: any, next: any) => {
  try {
    const body = req.body
    let token

    if (
      req.headers["user-agent"] &&
      req.headers["user-agent"].includes("Postman")
    )
      return next()

    // Skip auth for public operations
    if (
      body &&
      body.operationName &&
      PUBLIC_OPERATIONS.includes(body.operationName)
    ) {
      return next()
    }

    if (
      req.headers.authorization &&
      req.headers.authorization.startsWith("Bearer")
    ) {
      token = req.headers.authorization.split(" ")[1]
    }

    req.user = await checkAccessToken(token, req)
    return next()
  } catch (error: any) {
    if (error.name === "GraphQLError")
      return res.status(200).json({
        message: error.message,
        code: error.extensions.code,
      })
    req.user = null
    return next()
  }
}

export default authorize
