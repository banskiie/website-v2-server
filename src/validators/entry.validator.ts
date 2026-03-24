// import { z } from "zod"
// import { Gender } from "../types/shared.interface.js"
// import { JerseySize } from "../types/jersey.interface.js"
// import Player from "../models/player.model.js"
// import Event from "../models/event.model.js"
// import { EventGender, EventType } from "../types/event.interface.js"
// import Entry from "../models/entry.model.js"
// import { getYear } from "date-fns"
// import Tournament from "../models/tournament.model.js"

// const refine = async ({
//   data,
//   ctx,
//   type,
// }: {
//   data: any
//   ctx: any
//   type: "create" | "update" | "register"
// }) => {
//   const isUpdate = type === "update"

//   // Check if event exists

//   const event = await Event.findById(data.event)
//     .select("type gender minAge maxAge tournament isDissolved")
//     .lean()
//   if (!event && data.event)
//     ctx.addIssue({
//       code: "custom",
//       path: ["event"],
//       message: "Event does not exist",
//     })

//   // Check if tournament exists
//   const eventTournament = await Tournament.findById(event?.tournament)
//     .select("dates.tournamentStart")
//     .lean()
//   if (!eventTournament && event?.tournament)
//     ctx.addIssue({
//       code: "custom",
//       path: ["event"],
//       message: "Event does not exist",
//     })

//   if (event?.isDissolved) {
//     ctx.addIssue({
//       code: "custom",
//       path: ["isDissolved"],
//       message: "Event is already dissolved",
//     })
//     return
//   }

//   if (data.event) {
//     // Check if doubles or singles event
//     switch (event?.type) {
//       case EventType.SINGLES:
//         // In singles, only 1 player entry is allowed
//         if (data.player2Entry || data.connectedPlayer2) {
//           ctx.addIssue({
//             code: "custom",
//             path: ["player2Entry"],
//             message: "Only 1 Player entry is allowed in singles events",
//           })
//         }

//         // Check if player 1 gender matches event gender
//         if (
//           event?.gender !== EventGender.MIXED &&
//           data.player1Entry.gender !== event?.gender
//         ) {
//           ctx.addIssue({
//             code: "custom",
//             path: ["player1Entry", "gender"],
//             message: "Player 1 gender must match event gender",
//           })
//         }
//         break
//       case EventType.DOUBLES:
//         if (!data.player2Entry) {
//           ctx.addIssue({
//             code: "custom",
//             path: ["player2Entry"],
//             message: "2 Players are required in doubles events",
//           })
//           // Check if player 1 and player 2 are the same in event gender
//         }
//         switch (event?.gender) {
//           case EventGender.MALE:
//             if (data.player1Entry.gender !== event.gender) {
//               ctx.addIssue({
//                 code: "custom",
//                 path: ["player1Entry", "gender"],
//                 message: "Player 1 gender must match event gender",
//               })
//             }
//             if (data.player2Entry.gender !== event.gender) {
//               ctx.addIssue({
//                 code: "custom",
//                 path: ["player2Entry", "gender"],
//                 message: "Player 2 gender must match event gender",
//               })
//             }
//             break
//           case EventGender.FEMALE:
//             if (data.player1Entry.gender !== event.gender) {
//               ctx.addIssue({
//                 code: "custom",
//                 path: ["player1Entry", "gender"],
//                 message: "Player 1 gender must match event gender",
//               })
//             }
//             if (data.player2Entry.gender !== event.gender) {
//               ctx.addIssue({
//                 code: "custom",
//                 path: ["player2Entry", "gender"],
//                 message: "Player 2 gender must match event gender",
//               })
//             }
//             break
//           case EventGender.MIXED:
//             if (data.player1Entry.gender === data.player2Entry.gender) {
//               ctx.addIssue({
//                 code: "custom",
//                 path: ["player1Entry", "gender"],
//                 message: "Player 1 and Player 2 must be of different genders",
//               })
//             }
//             break
//         }
//         break
//     }

//     // Maximum age checks
//     if (!!event?.maxAge) {
//       const maxBirthYearAllowed =
//         getYear(eventTournament?.dates.tournamentStart as Date) - event.maxAge
//       const player1birthYear = getYear(new Date(data.player1Entry.birthDate))

//       // Player 1 max age check
//       if (player1birthYear < maxBirthYearAllowed)
//         ctx.addIssue({
//           code: "custom",
//           path: ["player1Entry", "birthdate"],
//           message: `Player 1 must have his/her birth year on or before ${maxBirthYearAllowed}`,
//         })

//       // Player 2 max age check if doubles
//       if (event.type === EventType.DOUBLES && data.player2Entry) {
//         const player2birthYear = getYear(new Date(data.player2Entry.birthDate))
//         if (player2birthYear < maxBirthYearAllowed)
//           ctx.addIssue({
//             code: "custom",
//             path: ["player2Entry", "birthdate"],
//             message: `Player 2 must have his/her birth year on or before ${maxBirthYearAllowed}`,
//           })
//       }
//     }

//     // Minimum age checks
//     if (!!event?.minAge) {
//       const minBirthYearAllowed =
//         getYear(eventTournament?.dates.tournamentStart as Date) - event.minAge
//       const player1birthYear = getYear(new Date(data.player1Entry.birthDate))

//       // Player 1 min age check
//       if (player1birthYear > minBirthYearAllowed)
//         ctx.addIssue({
//           code: "custom",
//           path: ["player1Entry", "birthdate"],
//           message: `Player 1 must have his/her birth year on or after ${minBirthYearAllowed}`,
//         })

//       // Player 2 min age check if doubles
//       if (event.type === EventType.DOUBLES && data.player2Entry) {
//         const player2birthYear = getYear(new Date(data.player2Entry.birthDate))
//         if (player2birthYear > minBirthYearAllowed)
//           ctx.addIssue({
//             code: "custom",
//             path: ["player2Entry", "birthdate"],
//             message: `Player 2 must have his/her birth year on or after ${minBirthYearAllowed}`,
//           })
//       }
//     }
//   }

//   // Check if connected players exist
//   if (
//     data.connectedPlayer1 &&
//     !(await Player.exists({ _id: data.connectedPlayer1 }))
//   ) {
//     ctx.addIssue({
//       code: "custom",
//       path: ["connectedPlayer1"],
//       message: "Connected player 1 does not exist",
//     })
//   }

//   if (
//     data.connectedPlayer2 &&
//     !(await Player.exists({ _id: data.connectedPlayer2 }))
//   ) {
//     ctx.addIssue({
//       code: "custom",
//       path: ["connectedPlayer2"],
//       message: "Connected player 2 does not exist",
//     })
//   }

//   if (
//     data.connectedPlayer1 === data.connectedPlayer2 &&
//     !!data.connectedPlayer1 &&
//     !!data.connectedPlayer2
//   ) {
//     ctx.addIssue({
//       code: "custom",
//       path: ["connectedPlayer2", "connectedPlayer1"],
//       message: "Player 2 cannot be the same as Player 1",
//     })
//   }
// }

// export const NewPlayerEntrySchema = z.object({
//   firstName: z
//     .string()
//     .nonempty("First name is required")
//     .max(50, "First name must be at most 50 characters long"),
//   middleName: z
//     .string()
//     .max(50, "Middle name must be at most 50 characters long")
//     .optional()
//     .nullable(),
//   lastName: z
//     .string()
//     .nonempty("Last name is required")
//     .max(50, "Last name must be at most 50 characters long"),
//   suffix: z
//     .string()
//     .max(10, "Suffix be at most 10 characters long")
//     .optional()
//     .nullable(),
//   gender: z.enum(Object.values(Gender)).nonoptional("Gender is required"),
//   birthDate: z.coerce.date("Invalid birth date"),
//   phoneNumber: z
//     .string()
//     .length(10, "Phone number must be exactly 10 digits long")
//     .regex(
//       /^9\d{9}$/,
//       "Phone number must start with '9' and contain 10 digits"
//     ),
//   email: z.email("Invalid email address"),
//   jerseySize: z.enum(Object.values(JerseySize)).optional().nullable(),
// })

// export const RegisterEntrySchema = z
//   .object({
//     event: z.string().nonempty("Event ID is required"),
//     club: z.string().optional(),
//     player1Entry: NewPlayerEntrySchema,
//     player2Entry: NewPlayerEntrySchema.optional().nullable(),
//   })
//   .superRefine(
//     async (data, ctx) => await refine({ data, ctx, type: "register" })
//   )

// export const CreateEntrySchema = z
//   .object({
//     event: z.string().nonempty("Event ID is required"),
//     club: z.string().optional(),
//     player1Entry: NewPlayerEntrySchema,
//     player2Entry: NewPlayerEntrySchema.optional().nullable(),
//     connectedPlayer1: z.string().optional().nullable(),
//     connectedPlayer2: z.string().optional().nullable(),
//     isInSoftware: z.boolean().default(false),
//     isEarlyBird: z.boolean().default(false),
//   })
//   .superRefine(async (data, ctx) => await refine({ data, ctx, type: "create" }))

// export const UpdatePlayerEntrySchema = z.object({
//   firstName: z
//     .string()
//     .max(50, "First name must be at most 50 characters long")
//     .optional(),
//   middleName: z
//     .string()
//     .max(50, "First name must be at most 50 characters long")
//     .optional()
//     .nullable(),
//   lastName: z
//     .string()
//     .max(50, "First name must be at most 50 characters long")
//     .optional()
//     .nullable(),
//   suffix: z
//     .string()
//     .max(10, "Suffix be at most 10 characters long")
//     .optional()
//     .nullable(),
//   gender: z
//     .enum(Object.values(Gender))
//     .nonoptional("Gender is required")
//     .optional(),
//   birthDate: z.coerce.date("Invalid birth date").optional(),
//   phoneNumber: z
//     .string()
//     .length(10, "Phone number must be exactly 10 digits long")
//     .regex(
//       /^9\d{9}$/,
//       "Phone number must start with '09' and contain 10 digits"
//     )
//     .transform(val => `${val}`).optional(),
//   email: z.email("Invalid email address").optional(),
//   jerseySize: z.enum(Object.values(JerseySize)).optional(),
// })

// export const UpdateEntrySchema = z
//   .object({
//     _id: z.string().nonempty("Entry ID is required"),
//     event: z.string().optional(),
//     club: z.string().optional(),
//     player1Entry: UpdatePlayerEntrySchema.optional(),
//     player2Entry: UpdatePlayerEntrySchema.optional().nullable(),
//     isInSoftware: z.boolean().default(false).optional(),
//     isEarlyBird: z.boolean().default(false).optional(),
//   })
//   .superRefine(async (data, ctx) => await refine({ data, ctx, type: "update" }))

// export const AssignPlayersSchema = z
//   .object({
//     entry: z.string().nonempty("Entry ID is required"),
//     isPlayer1New: z.boolean().default(false),
//     isPlayer2New: z.boolean().default(false).nullable(),
//     connectedPlayer1: z.string().optional().nullable(),
//     connectedPlayer2: z.string().optional().nullable(),
//   })
//   .superRefine(async (data, ctx) => {
//     const entry = await Entry.findById(data.entry)
//     if (!entry)
//       ctx.addIssue({
//         code: "custom",
//         path: ["entry"],
//         message: "Entry does not exits",
//       })

//     const event = await Event.findById(entry?.event).select("type").lean()
//     if (!event)
//       ctx.addIssue({
//         code: "custom",
//         path: ["event"],
//         message: "Event does not exits",
//       })

//     // Player 1 is false, and no connected player 1
//     if (!data.isPlayer1New && !data.connectedPlayer1) {
//       ctx.addIssue({
//         code: "custom",
//         path: ["connectedPlayer1"],
//         message: "If player 1 is not new, please provide a connected player 1.",
//       })
//     }

//     // Validate connected player 1
//     if (
//       data.connectedPlayer1 &&
//       !(await Player.exists({ _id: data.connectedPlayer1 }))
//     ) {
//       ctx.addIssue({
//         code: "custom",
//         path: ["connectedPlayer1"],
//         message: "Please connect a valid player 1.",
//       })
//     }

//     // If doubles, validate player 2 details
//     if (event?.type === EventType.DOUBLES) {
//       // Player 2 is false, and no connected player 2
//       if (!data.isPlayer2New && !data.connectedPlayer2) {
//         ctx.addIssue({
//           code: "custom",
//           path: ["connectedPlayer2"],
//           message:
//             "If player 2 is not new, please provide a connected player 2.",
//         })
//       }
//       // Validate connected player 2
//       if (
//         data.connectedPlayer2 &&
//         !(await Player.exists({ _id: data.connectedPlayer2 }))
//       ) {
//         ctx.addIssue({
//           code: "custom",
//           path: ["connectedPlayer2"],
//           message: "Please connect a valid player 2.",
//         })
//       }
//       // player 1 and 2 must not be equal
//       if (
//         data.connectedPlayer1 &&
//         data.connectedPlayer2 &&
//         data.connectedPlayer1 === data.connectedPlayer2
//       ) {
//         ctx.addIssue({
//           code: "custom",
//           path: ["connectedPlayer2"],
//           message: "Cannot connect the same player",
//         })
//       }
//     }
//   })

import { z } from "zod"
import { Gender } from "../types/shared.interface.js"
import { JerseySize } from "../types/jersey.interface.js"
import Player from "../models/player.model.js"
import Event from "../models/event.model.js"
import { EventGender, EventType } from "../types/event.interface.js"
import Entry from "../models/entry.model.js"
import { getYear } from "date-fns"
import Tournament from "../models/tournament.model.js"

// Helper function to check if event has reached max entries
const checkEventMaxEntries = async (eventId: string, ctx: any, path: string = "event", excludeEntryId?: string) => {
  const event = await Event.findById(eventId).select("maxEntries")
  if (!event) return false

  if (event.maxEntries && event.maxEntries > 0) {
    // Build query to count existing entries
    const query: any = {
      event: eventId,
      "statuses.status": { $ne: "CANCELLED" } // Exclude cancelled entries
    }

    // Exclude specific entry ID if provided (for updates)
    if (excludeEntryId) {
      query._id = { $ne: excludeEntryId }
    }

    const entryCount = await Entry.countDocuments(query)

    if (entryCount >= event.maxEntries) {
      ctx.addIssue({
        code: "custom",
        path: [path],
        message: `Event has reached its maximum capacity of ${event.maxEntries} entries.`,
      })
      return true // Return true if limit reached
    }
  }
  return false // Return false if limit not reached
}

const refine = async ({
  data,
  ctx,
  type,
}: {
  data: any
  ctx: any
  type: "create" | "update" | "register"
}) => {
  const isUpdate = type === "update"

  // Check if event exists
  const event = await Event.findById(data.event)
    .select("type gender minAge maxAge tournament isDissolved maxEntries")
    .lean()
  if (!event && data.event)
    ctx.addIssue({
      code: "custom",
      path: ["event"],
      message: "Event does not exist",
    })

  // Check if tournament exists
  const eventTournament = await Tournament.findById(event?.tournament)
    .select("dates.tournamentStart")
    .lean()
  if (!eventTournament && event?.tournament)
    ctx.addIssue({
      code: "custom",
      path: ["event"],
      message: "Event does not exist",
    })

  if (event?.isDissolved) {
    ctx.addIssue({
      code: "custom",
      path: ["isDissolved"],
      message: "Event is already dissolved",
    })
    return
  }

  // Check max entries for create and register operations
  if (type === "create" || type === "register") {
    await checkEventMaxEntries(data.event, ctx, "event")
  }

  // For update operations, check if event is being changed
  if (type === "update" && data.event) {
    // Get the existing entry to check if event is actually changing
    const existingEntry = await Entry.findById(data._id).select("event")
    if (existingEntry && existingEntry.event.toString() !== data.event) {
      await checkEventMaxEntries(data.event, ctx, "event", data._id)
    }
  }

  if (data.event) {
    // Check if doubles or singles event
    switch (event?.type) {
      case EventType.SINGLES:
        // In singles, only 1 player entry is allowed
        if (data.player2Entry || data.connectedPlayer2) {
          ctx.addIssue({
            code: "custom",
            path: ["player2Entry"],
            message: "Only 1 Player entry is allowed in singles events",
          })
        }

        // Check if player 1 gender matches event gender
        if (
          event?.gender !== EventGender.MIXED &&
          data.player1Entry.gender !== event?.gender
        ) {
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
            if (data.player2Entry && data.player2Entry.gender !== event.gender) {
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
            if (data.player2Entry && data.player2Entry.gender !== event.gender) {
              ctx.addIssue({
                code: "custom",
                path: ["player2Entry", "gender"],
                message: "Player 2 gender must match event gender",
              })
            }
            break
          case EventGender.MIXED:
            if (data.player1Entry.gender === data.player2Entry?.gender) {
              ctx.addIssue({
                code: "custom",
                path: ["player1Entry", "gender"],
                message: "Player 1 and Player 2 must be of different genders",
              })
            }
            break
        }
        break
    }

    // Maximum age checks
    if (!!event?.maxAge) {
      const maxBirthYearAllowed =
        getYear(eventTournament?.dates.tournamentStart as Date) - event.maxAge
      const player1birthYear = getYear(new Date(data.player1Entry.birthDate))

      // Player 1 max age check
      if (player1birthYear < maxBirthYearAllowed)
        ctx.addIssue({
          code: "custom",
          path: ["player1Entry", "birthdate"],
          message: `Player 1 must have his/her birth year on or before ${maxBirthYearAllowed}`,
        })

      // Player 2 max age check if doubles
      if (event.type === EventType.DOUBLES && data.player2Entry) {
        const player2birthYear = getYear(new Date(data.player2Entry.birthDate))
        if (player2birthYear < maxBirthYearAllowed)
          ctx.addIssue({
            code: "custom",
            path: ["player2Entry", "birthdate"],
            message: `Player 2 must have his/her birth year on or before ${maxBirthYearAllowed}`,
          })
      }
    }

    // Minimum age checks
    if (!!event?.minAge) {
      const minBirthYearAllowed =
        getYear(eventTournament?.dates.tournamentStart as Date) - event.minAge
      const player1birthYear = getYear(new Date(data.player1Entry.birthDate))

      // Player 1 min age check
      if (player1birthYear > minBirthYearAllowed)
        ctx.addIssue({
          code: "custom",
          path: ["player1Entry", "birthdate"],
          message: `Player 1 must have his/her birth year on or after ${minBirthYearAllowed}`,
        })

      // Player 2 min age check if doubles
      if (event.type === EventType.DOUBLES && data.player2Entry) {
        const player2birthYear = getYear(new Date(data.player2Entry.birthDate))
        if (player2birthYear > minBirthYearAllowed)
          ctx.addIssue({
            code: "custom",
            path: ["player2Entry", "birthdate"],
            message: `Player 2 must have his/her birth year on or after ${minBirthYearAllowed}`,
          })
      }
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
    .max(10, "Suffix be at most 10 characters long")
    .optional()
    .nullable(),
  gender: z.enum(Object.values(Gender)).nonoptional("Gender is required"),
  birthDate: z.coerce.date("Invalid birth date"),
  phoneNumber: z
    .string()
    .length(10, "Phone number must be exactly 10 digits long")
    .regex(
      /^9\d{9}$/,
      "Phone number must start with '9' and contain 10 digits"
    ),
  email: z.email("Invalid email address"),
  jerseySize: z.enum(Object.values(JerseySize)).optional().nullable(),
})

export const RegisterEntrySchema = z
  .object({
    event: z.string().nonempty("Event ID is required"),
    club: z.string().optional(),
    player1Entry: NewPlayerEntrySchema,
    player2Entry: NewPlayerEntrySchema.optional().nullable(),
  })
  .superRefine(
    async (data, ctx) => await refine({ data, ctx, type: "register" })
  )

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
    .max(10, "Suffix be at most 10 characters long")
    .optional()
    .nullable(),
  gender: z
    .enum(Object.values(Gender))
    .nonoptional("Gender is required")
    .optional(),
  birthDate: z.coerce.date("Invalid birth date").optional(),
  phoneNumber: z
    .string()
    .length(10, "Phone number must be exactly 10 digits long")
    .regex(
      /^9\d{9}$/,
      "Phone number must start with '09' and contain 10 digits"
    )
    .transform(val => `${val}`).optional(),
  email: z.email("Invalid email address").optional(),
  jerseySize: z.enum(Object.values(JerseySize)).optional(),
})

export const UpdateEntrySchema = z
  .object({
    _id: z.string().nonempty("Entry ID is required"),
    event: z.string().optional(),
    club: z.string().optional(),
    player1Entry: UpdatePlayerEntrySchema.optional(),
    player2Entry: UpdatePlayerEntrySchema.optional().nullable(),
    isInSoftware: z.boolean().default(false).optional(),
    isEarlyBird: z.boolean().default(false).optional(),
  })
  .superRefine(async (data, ctx) => await refine({ data, ctx, type: "update" }))

export const AssignPlayersSchema = z
  .object({
    entry: z.string().nonempty("Entry ID is required"),
    isPlayer1New: z.boolean().default(false),
    isPlayer2New: z.boolean().default(false).nullable(),
    connectedPlayer1: z.string().optional().nullable(),
    connectedPlayer2: z.string().optional().nullable(),
  })
  .superRefine(async (data, ctx) => {
    const entry = await Entry.findById(data.entry)
    if (!entry)
      ctx.addIssue({
        code: "custom",
        path: ["entry"],
        message: "Entry does not exits",
      })

    const event = await Event.findById(entry?.event).select("type").lean()
    if (!event)
      ctx.addIssue({
        code: "custom",
        path: ["event"],
        message: "Event does not exits",
      })

    // Player 1 is false, and no connected player 1
    if (!data.isPlayer1New && !data.connectedPlayer1) {
      ctx.addIssue({
        code: "custom",
        path: ["connectedPlayer1"],
        message: "If player 1 is not new, please provide a connected player 1.",
      })
    }

    // Validate connected player 1
    if (
      data.connectedPlayer1 &&
      !(await Player.exists({ _id: data.connectedPlayer1 }))
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["connectedPlayer1"],
        message: "Please connect a valid player 1.",
      })
    }

    // If doubles, validate player 2 details
    if (event?.type === EventType.DOUBLES) {
      // Player 2 is false, and no connected player 2
      if (!data.isPlayer2New && !data.connectedPlayer2) {
        ctx.addIssue({
          code: "custom",
          path: ["connectedPlayer2"],
          message:
            "If player 2 is not new, please provide a connected player 2.",
        })
      }
      // Validate connected player 2
      if (
        data.connectedPlayer2 &&
        !(await Player.exists({ _id: data.connectedPlayer2 }))
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["connectedPlayer2"],
          message: "Please connect a valid player 2.",
        })
      }
      // player 1 and 2 must not be equal
      if (
        data.connectedPlayer1 &&
        data.connectedPlayer2 &&
        data.connectedPlayer1 === data.connectedPlayer2
      ) {
        ctx.addIssue({
          code: "custom",
          path: ["connectedPlayer2"],
          message: "Cannot connect the same player",
        })
      }
    }
  })