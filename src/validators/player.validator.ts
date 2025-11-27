import { z } from "zod"
import { Gender } from "../types/shared.interface.js"
import { PlayerLevel, ValidDocumentType } from "../types/player.interface.js"

export const CreatePlayerSchema = z.object({
  firstName: z
    .string()
    .nonempty("First name is required")
    .min(2, "First name must be at least 2 character long")
    .max(50, "First name must be at most 50 character long")
    .trim(),
  middleName: z.string().trim().optional(),
  lastName: z
    .string()
    .nonempty("Last name is required")
    .min(2, "Last name must be at least 2 character long")
    .max(50, "Last name must be at most 50 character long")
    .trim(),
  suffix: z.string().trim().optional(),
  gender: z
    .enum(Object.values(Gender))
    .nonoptional("Gender is required")
    .default(Gender.MALE),
  birthDate: z.coerce.date().nonoptional("birthDate is required"),
  email: z.string().email("Invalid email address").optional().or(z.literal("")),
  phoneNumber: z
    .string()
    .refine(
      (val) => val === "" || (/^09\d{9}$/.test(val) && val.length === 11),
      {
        message:
          "Phone number must be empty or start with '09' and be exactly 11 digits",
      }
    ),
  levels: z
    .array(
      z.object({
        level: z
          .enum(Object.values(PlayerLevel))
          .nonoptional("Level is required"),
        dateLevelled: z.coerce.date().nonoptional("Date levelled is required"),
      })
    )
    .default([]),
  validDocuments: z
    .array(
      z.object({
        documentURL: z.string().url("Invalid document URL"),
        documentType: z
          .enum(Object.values(ValidDocumentType))
          .nonoptional("Document type is required"),
        dateUploaded: z.coerce.date().nonoptional("Date uploaded is required"),
      })
    )
    .default([]),
})

export const UpdatePlayerSchema = z.object({
  _id: z.string().nonempty("User ID is required"),
  firstName: z
    .string()
    .nonempty("First name is required")
    .min(2, "First name must be at least 2 character long")
    .max(50, "First name must be at most 50 character long")
    .trim()
    .optional(),
  middleName: z.string().trim().optional(),
  lastName: z
    .string()
    .nonempty("Last name is required")
    .min(2, "Last name must be at least 2 character long")
    .max(50, "Last name must be at most 50 character long")
    .trim()
    .optional(),
  suffix: z.string().trim().optional(),
  gender: z.enum(Object.values(Gender)).default(Gender.MALE).optional(),
  birthDate: z.coerce.date().optional(),
  email: z.email("Invalid email address").optional(),
  phoneNumber: z
    .string()
    .length(11, "Phone number must be exactly 11 digits long")
    .regex(
      /^09\d{9}$/,
      "Phone number must start with '09' and contain 11 digits"
    )
    .optional(),
  levels: z
    .array(
      z.object({
        level: z
          .enum(Object.values(PlayerLevel))
          .nonoptional("Level is required"),
        dateLevelled: z.coerce.date().nonoptional("Date levelled is required"),
      })
    )
    .default([])
    .optional(),
  validDocuments: z
    .array(
      z.object({
        documentURL: z.string().url("Invalid document URL"),
        documentType: z
          .enum(Object.values(ValidDocumentType))
          .nonoptional("Document type is required"),
        dateUploaded: z.coerce.date().nonoptional("Date uploaded is required"),
      })
    )
    .default([])
    .optional(),
})
