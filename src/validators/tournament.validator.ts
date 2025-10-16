import { z } from "zod"
import Tournament from "../models/tournament.model.js"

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
  let tournament = null
  if (isUpdate) tournament = await Tournament.findById(data._id)

  // Check if tournament name exist
  const tournamentNameExists = await Tournament.exists({ name: data.name })
  if (tournamentNameExists && (!isUpdate || data.name !== tournament?.name)) {
    // If creating, check if name is not taken else if updating, check if name is not taken by others
    ctx.addIssue({
      code: "custom",
      path: ["name"],
      message: "Tournament name already exists",
    })
  }

  // Check if ticket already exist
  const ticketExists = await Tournament.exists({
    "settings.ticket": data.settings.ticket,
  })
  if (
    ticketExists &&
    (!isUpdate || data.settings.ticket !== tournament?.settings?.ticket)
  ) {
    // If creating, check if ticket is not taken else if updating, check if ticket is not taken by others
    ctx.addIssue({
      code: "custom",
      path: ["settings.ticket"],
      message: "Tournament Ticket name already exists",
    })
  }

  // Date Validation
  if (data.dates && data.settings) {
    const {
      registrationStart,
      registrationEnd,
      earlyBirdRegistrationEnd,
      earlyBirdPaymentEnd,
      registrationPaymentEnd,
      tournamentStart,
      tournamentEnd,
    } = data.dates!
    const { hasEarlyBird } = data?.settings

    // Validate Early Bird dates if Early Bird is enabled
    if (hasEarlyBird) {
      if (!earlyBirdRegistrationEnd) {
        ctx.addIssue({
          code: "custom",
          path: ["dates.earlyBirdRegistrationEnd"],
          message:
            "Early Bird Registration End date is required when Early Bird is enabled.",
        })
      }

      if (!earlyBirdPaymentEnd) {
        ctx.addIssue({
          code: "custom",
          path: ["dates.earlyBirdPaymentEnd"],
          message:
            "Early Bird Payment End date is required when Early Bird is enabled.",
        })
      }
    }

    // Registration Start must not be later than Registration End
    if (registrationStart > registrationEnd) {
      ctx.addIssue({
        code: "custom",
        path: ["dates.registrationEnd"],
        message:
          "Registration starting date must not be later than registration ending date",
      })
    }

    // Tournament Start must not be later than Tournament End
    if (tournamentStart > tournamentEnd) {
      ctx.addIssue({
        code: "custom",
        path: ["dates.tournamentEnd"],
        message:
          "Tournament start date must not be later than tournament end date",
      })
    }

    // General validation to ensure no date overlaps with Tournament Start
    if (
      registrationStart > tournamentStart ||
      registrationEnd > tournamentStart ||
      earlyBirdRegistrationEnd! > tournamentStart ||
      earlyBirdPaymentEnd! > tournamentStart ||
      registrationPaymentEnd > tournamentStart
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["dates.tournamentStart"],
        message:
          "Tournament start date must not overlap with any registration or payment dates",
      })
    }
  }
}

export const CreateTournamentSchema = z
  .object({
    name: z
      .string()
      .nonempty("Name is required")
      .min(2, "Name must be at least 2 character long")
      .max(50, "Name must be at most 50 character long")
      .trim(),
    settings: z.object({
      hasEarlyBird: z.boolean().default(false),
      hasFreeJersey: z.boolean().default(false),
      ticket: z
        .string()
        .min(2, "Name must be at least 2 character long")
        .max(5, "Name must be at most 5 character long")
        .trim(),
      maxEntriesPerPlayer: z
        .number()
        .min(0, "Max Entries Per Player must be at least 0")
        .max(100, "Max Entries Per Player must be at most 100"),
    }),
    dates: z.object({
      registrationStart: z.coerce.date(
        "Registration Start must be a valid date"
      ),
      registrationEnd: z.coerce.date("Registration End must be a valid date"),
      earlyBirdRegistrationEnd: z.coerce.date().optional(),
      earlyBirdPaymentEnd: z.coerce.date().optional(),
      registrationPaymentEnd: z.coerce.date(
        "Registration Payment End must be a valid date"
      ),
      tournamentStart: z.coerce.date("Tournament Start must be a valid date"),
      tournamentEnd: z.coerce.date("Tournament End must be a valid date"),
    }),
    banks: z
      .array(
        z.object({
          name: z
            .string()
            .nonempty("Bank name is required")
            .min(2, "Name must be at least 2 character long")
            .max(50, "Name must be at most 50 character long")
            .trim(),
          accountNumber: z
            .string()
            .nonempty("Name is required")
            .min(2, "Name must be at least 2 character long")
            .max(50, "Name must be at most 50 character long")
            .trim(),
          imageURL: z.string().trim().optional(),
        })
      )
      .min(1, "At least one bank is required"),
  })
  .superRefine(async (data, ctx) => await refine({ data, ctx, type: "create" }))

export const UpdateTournamentSchema = z
  .object({
    _id: z.string().nonempty("Tournament ID is required"),
    name: z
      .string()
      .nonempty("Name is required")
      .min(2, "Name must be at least 2 character long")
      .max(50, "Name must be at most 50 character long")
      .trim()
      .optional(),
    settings: z
      .object({
        hasEarlyBird: z.boolean().default(false),
        hasFreeJersey: z.boolean().default(false),
        ticket: z
          .string()
          .min(2, "Name must be at least 2 character long")
          .max(5, "Name must be at most 5 character long")
          .trim()
          .optional(),
      })
      .optional(),
    dates: z
      .object({
        registrationStart: z.coerce
          .date("Registration Start must be a valid date")
          .optional(),
        registrationEnd: z.coerce
          .date("Registration End must be a valid date")
          .optional(),
        earlyBirdRegistrationEnd: z.coerce.date().optional(),
        earlyBirdPaymentEnd: z.coerce.date().optional(),
        registrationPaymentEnd: z.coerce
          .date("Registration Payment End must be a valid date")
          .optional(),
        tournamentStart: z.coerce
          .date("Tournament Start must be a valid date")
          .optional(),
        tournamentEnd: z.coerce
          .date("Tournament End must be a valid date")
          .optional(),
      })
      .optional(),
    banks: z
      .array(
        z.object({
          name: z
            .string()
            .nonempty("Bank name is required")
            .min(2, "Name must be at least 2 character long")
            .max(50, "Name must be at most 50 character long")
            .trim()
            .optional(),
          accountNumber: z
            .string()
            .nonempty("Name is required")
            .min(2, "Name must be at least 2 character long")
            .max(50, "Name must be at most 50 character long")
            .trim()
            .optional(),
          imageURL: z.string().trim().optional(),
        })
      )
      .min(1, "At least one bank is required")
      .optional(),
  })
  .superRefine(async (data, ctx) => await refine({ data, ctx, type: "update" }))
// .superRefine(async (data, ctx) => {
//   //check if self
//   const tournament = await Tournament.findById(data._id)

//   // Check if tournament name exist
//   const tournamentExist = await Tournament.exists({ name: data.name })

//   if (tournamentExist && data.name !== tournament?.name) {
//     ctx.addIssue({
//       code: "custom",
//       path: ["name"],
//       message: "Tournament name already exists",
//     })
//   }

//   // Check if ticket already exist
//   const ticketExist = await Tournament.exists({
//     "settings.ticket": data.settings.ticket,
//   })
//   if (ticketExist && data.settings.ticket !== tournament?.settings?.ticket) {
//     ctx.addIssue({
//       code: "custom",
//       path: ["settings.ticket"],
//       message: "Tournament Ticket name already exists",
//     })
//   }

//   //dates validation
//   // const registrationStart = val?.dates?.registrationStart

//   const {
//     registrationStart,
//     registrationEnd,
//     earlyBirdRegistrationEnd,
//     earlyBirdPaymentEnd,
//     registrationPaymentEnd,
//     tournamentStart,
//     tournamentEnd,
//   } = data?.dates!
//   const hasEB = data.settings.hasEarlyBird

//   if (registrationStart! > registrationEnd!) {
//     ctx.addIssue({
//       code: "custom",
//       path: ["dates.registrationEnd"],
//       message:
//         "Registration starting date must not be later than registration ending date",
//     })
//   }

//   if (hasEB) {
//     if (!earlyBirdRegistrationEnd) {
//       ctx.addIssue({
//         code: "custom",
//         path: ["dates.earlyBirdRegistrationEnd"],
//         message:
//           "Early Bird Registration End date is required when Early Bird is enabled.",
//       })
//     }

//     if (!earlyBirdPaymentEnd) {
//       ctx.addIssue({
//         code: "custom",
//         path: ["dates.earlyBirdPaymentEnd"],
//         message:
//           "Early Bird Payment End date is required when Early Bird is enabled.",
//       })
//     }
//   }

//   if (tournamentStart! > tournamentEnd!) {
//     ctx.addIssue({
//       code: "custom",
//       path: ["dates.tournamentEnd"],
//       message:
//         "Tournament start date must not be later than tournament end date",
//     })
//   }
//   //never mag else kai mulabay permi

//   if (
//     registrationStart! > tournamentStart! ||
//     registrationEnd! > tournamentStart! ||
//     earlyBirdRegistrationEnd! > tournamentStart! ||
//     earlyBirdPaymentEnd! > tournamentStart! ||
//     registrationPaymentEnd! > tournamentStart!
//   ) {
//     ctx.addIssue({
//       code: "custom",
//       path: ["dates.tournamentStart"],
//       message:
//         "Tournament start date must not overlap with any registration or payment dates",
//     })
//   }
// })
