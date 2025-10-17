import { z } from "zod"
import {
  EventCurrency,
  EventGender,
  EventLocation,
  EventType,
} from "../types/event.interface.js"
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
  // Check if early bird price is less than regular price
  if (
    data.earlyBirdPricePerPlayer &&
    data.earlyBirdPricePerPlayer >= data.pricePerPlayer
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["earlyBirdPricePerPlayer"],
      message: "Early bird price must be less than regular price",
    })
  }

  // Check if minAge is less than maxAge
  if (!!(data.minAge && data.maxAge) && data.minAge > data.maxAge) {
    ctx.addIssue({
      code: "custom",
      path: ["minAge"],
      message: "Minimum age must be less than maximum age",
    })
  }

  // Check if tournament exists
  if (data.tournament && !(await Tournament.exists({ _id: data.tournament }))) {
    ctx.addIssue({
      code: "custom",
      path: ["tournament"],
      message: "Tournament does not exist",
    })
  }
}

export const CreateEventSchema = z
  .object({
    name: z
      .string()
      .nonempty("Name is required")
      .min(2, "Name must be at least 2 character long")
      .max(50, "Name must be at most 50 character long")
      .trim(),
    gender: z
      .enum(Object.values(EventGender))
      .nonoptional("Gender is required")
      .default(EventGender.MALE),
    type: z
      .enum(Object.values(EventType))
      .nonoptional("Type is required")
      .default(EventType.SINGLES),
    pricePerPlayer: z
      .number()
      .min(0, "Price per player must be at least 0")
      .nonoptional("Price per player is required"),
    earlyBirdPricePerPlayer: z
      .number()
      .min(0, "Early bird price per player must be at least 0")
      .optional()
      .nullable(),
    currency: z
      .enum(Object.values(EventCurrency))
      .nonoptional("Currency is required")
      .default(EventCurrency.PHP),
    location: z
      .enum(Object.values(EventLocation))
      .nonoptional("Location is required")
      .default(EventLocation.NATIONAL),
    maxAge: z
      .number()
      .min(0, "Max age must be at least 0")
      .optional()
      .nullable(),
    minAge: z
      .number()
      .min(0, "Min age must be at least 0")
      .optional()
      .nullable(),
    tournament: z.string().nonempty("Tournament ID is required"),
    isDissolved: z.boolean().default(false),
    maxEntries: z
      .number()
      .min(0, "Max entries must not be less than 0.")
      .nonoptional("Max entries is required"),
  })
  .superRefine(async (data, ctx) => await refine({ data, ctx, type: "create" }))

export const UpdateEventSchema = z
  .object({
    name: z
      .string()
      .nonempty("Name is required")
      .min(2, "Name must be at least 2 character long")
      .max(50, "Name must be at most 50 character long")
      .trim()
      .optional()
      .nullable(),
    gender: z
      .enum(Object.values(EventGender))
      .default(EventGender.MALE)
      .optional(),
    type: z
      .enum(Object.values(EventType))
      .default(EventType.SINGLES)
      .optional(),
    pricePerPlayer: z
      .number()
      .min(0, "Price per player must be at least 0")
      .optional()
      .nullable(),
    earlyBirdPricePerPlayer: z
      .number()
      .min(0, "Early bird price per player must be at least 0")
      .optional()
      .nullable(),
    currency: z
      .enum(Object.values(EventCurrency))
      .default(EventCurrency.PHP)
      .optional()
      .nullable(),
    location: z.enum(Object.values(EventLocation)).optional().nullable(),
    maxAge: z
      .number()
      .min(0, "Max age must be at least 0")
      .optional()
      .nullable(),
    minAge: z
      .number()
      .min(0, "Min age must be at least 0")
      .optional()
      .nullable(),
    tournament: z.string().optional().nullable(),
    isDissolved: z.boolean().default(false).optional().nullable(),
    maxEntries: z
      .number()
      .min(0, "Max entries must not be less than 0.")
      .optional()
      .nullable(),
  })
  .superRefine(async (data, ctx) => await refine({ data, ctx, type: "update" }))
