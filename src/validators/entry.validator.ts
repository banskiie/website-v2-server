import { z } from "zod"
import { Gender } from "../types/shared.interface.js"
import { JerseySize } from "../types/jersey.interface.js"
import Player from "../models/player.model.js"
import Event from "../models/event.model.js"
import { EventGender, EventType } from "../types/event.interface.js"

const refine = async ({
  data,
  ctx,
  type,
}: {
  data: any
  ctx: any
  type: "create" | "update"
}) => {
  const isUpdate = type === "update"

  // Check if tournament exists
  if (data.event && !(await Event.exists({ _id: data.event }))) {
    ctx.addIssue({
      code: "custom",
      path: ["event"],
      message: "Event does not exist",
    })
  }

  if (data.event) {
    const event = await Event.findById(data.event).select("type gender").lean()
    // Check if doubles or singles event
    switch (event?.type) {
      case EventType.SINGLES:
        if (data.player2Entry || data.connectedPlayer2) {
          ctx.addIssue({
            code: "custom",
            path: ["player2Entry"],
            message: "Only 1 Player entry is allowed in singles events",
          })
        }
        if (data.player1Entry.gender !== event?.gender) {
          ctx.addIssue({
            code: "custom",
            path: ["player1Entry", "gender"],
            message: "Player 1 gender must match event gender",
          })
        }
        break
      case EventType.DOUBLES:
        if (!data.player2Entry) {
          ctx.addIssue({
            code: "custom",
            path: ["player2Entry"],
            message: "2 Players are required in doubles events",
          })
          // Check if player 1 and player 2 are the same in event gender
        }
        switch (event?.gender) {
          case EventGender.MALE:
            if (data.player1Entry.gender !== event.gender) {
              ctx.addIssue({
                code: "custom",
                path: ["player1Entry", "gender"],
                message: "Player 1 gender must match event gender",
              })
            }
            if (data.player2Entry.gender !== event.gender) {
              ctx.addIssue({
                code: "custom",
                path: ["player2Entry", "gender"],
                message: "Player 2 gender must match event gender",
              })
            }
            break
          case EventGender.FEMALE:
            if (data.player1Entry.gender !== event.gender) {
              ctx.addIssue({
                code: "custom",
                path: ["player1Entry", "gender"],
                message: "Player 1 gender must match event gender",
              })
            }
            if (data.player2Entry.gender !== event.gender) {
              ctx.addIssue({
                code: "custom",
                path: ["player2Entry", "gender"],
                message: "Player 2 gender must match event gender",
              })
            }
            break
          case EventGender.MIXED:
            if (data.player1Entry.gender === data.player2Entry.gender) {
              ctx.addIssue({
                code: "custom",
                path: ["player1Entry", "gender"],
                message: "Player 1 and Player 2 must be of different genders",
              })
            }
        }
        break
    }
  }

  // Check if connected players exist
  if (
    data.connectedPlayer1 &&
    !(await Player.exists({ _id: data.connectedPlayer1 }))
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["connectedPlayer1"],
      message: "Connected player 1 does not exist",
    })
  }

  if (
    data.connectedPlayer2 &&
    !(await Player.exists({ _id: data.connectedPlayer2 }))
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["connectedPlayer2"],
      message: "Connected player 2 does not exist",
    })
  }

  if (
    data.connectedPlayer1 === data.connectedPlayer2 &&
    !!data.connectedPlayer1 &&
    !!data.connectedPlayer2
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["connectedPlayer2", "connectedPlayer1"],
      message: "Player 2 cannot be the same as Player 1",
    })
  }
}

export const NewPlayerEntrySchema = z.object({
  firstName: z
    .string()
    .nonempty("First name is required")
    .max(50, "First name must be at most 50 characters long"),
  middleName: z
    .string()
    .max(50, "Middle name must be at most 50 characters long")
    .optional()
    .nullable(),
  lastName: z
    .string()
    .nonempty("Last name is required")
    .max(50, "Last name must be at most 50 characters long"),
  suffix: z
    .string()
    .max(10, "Suffix must be at most 10 characters long")
    .optional()
    .nullable(),
  gender: z.enum(Object.values(Gender)).nonoptional("Gender is required"),
  birthDate: z.coerce.date("Invalid birth date"),
  phoneNumber: z
    .string()
    .length(11, "Phone number must be exactly 11 digits long")
    .regex(
      /^09\d{9}$/,
      "Phone number must start with '09' and contain 11 digits"
    ),
  email: z.email("Invalid email address"),
  jerseySize: z.enum(Object.values(JerseySize)).optional().nullable(),
})

export const RegisterEntrySchema = z.object({
  event: z.string().nonempty("Event ID is required"),
  club: z.string().optional(),
  player1Entry: NewPlayerEntrySchema,
  player2Entry: NewPlayerEntrySchema.optional().nullable(),
})

export const CreateEntrySchema = z
  .object({
    event: z.string().nonempty("Event ID is required"),
    club: z.string().optional(),
    player1Entry: NewPlayerEntrySchema,
    player2Entry: NewPlayerEntrySchema.optional().nullable(),
    connectedPlayer1: z.string().optional().nullable(),
    connectedPlayer2: z.string().optional().nullable(),
    isInSoftware: z.boolean().default(false),
    isEarlyBird: z.boolean().default(false),
  })
  .superRefine(async (data, ctx) => await refine({ data, ctx, type: "create" }))

export const UpdatePlayerEntrySchema = z.object({
  firstName: z
    .string()
    .max(50, "First name must be at most 50 characters long")
    .optional(),
  middleName: z
    .string()
    .max(50, "First name must be at most 50 characters long")
    .optional()
    .nullable(),
  lastName: z
    .string()
    .max(50, "First name must be at most 50 characters long")
    .optional()
    .nullable(),
  suffix: z
    .string()
    .max(10, "Suffix must be at most 10 characters long")
    .optional(),
  gender: z
    .enum(Object.values(Gender))
    .nonoptional("Gender is required")
    .optional(),
  birthDate: z.coerce.date("Invalid birth date").optional(),
  phoneNumber: z
    .string()
    .length(11, "Phone number must be exactly 11 digits long")
    .regex(
      /^09\d{9}$/,
      "Phone number must start with '09' and contain 11 digits"
    )
    .optional(),
  email: z.email("Invalid email address").optional(),
  jerseySize: z.enum(Object.values(JerseySize)).optional(),
})

export const UpdateEntrySchema = z
  .object({
    event: z.string().optional(),
    club: z.string().optional(),
    player1Entry: UpdatePlayerEntrySchema.optional(),
    player2Entry: UpdatePlayerEntrySchema.optional(),
    connectedPlayer1: z.string().optional(),
    connectedPlayer2: z.string().optional(),
    isInSoftware: z.boolean().default(false).optional(),
    isEarlyBird: z.boolean().default(false).optional(),
  })
  .superRefine(async (data, ctx) => await refine({ data, ctx, type: "update" }))
