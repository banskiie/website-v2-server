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
  // Check if min valid birthday is less than max valid birthday
  if (
    data.minValidBirthday &&
    data.maxValidBirthday &&
    data.minValidBirthday >= data.maxValidBirthday
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["minValidBirthday"],
      message: "Min valid birthday must be less than max valid birthday",
    })
  }

  // Check if tournament exists
  const tournamentExist = await Tournament.exists({ _id: data.tournament })
  if (!tournamentExist) {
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
      .optional(),
    currency: z
      .enum(Object.values(EventCurrency))
      .nonoptional("Currency is required")
      .default(EventCurrency.PHP),
    location: z
      .enum(Object.values(EventLocation))
      .nonoptional("Location is required")
      .default(EventLocation.NATIONAL),
    maxValidBirthday: z.coerce.date().optional(),
    minValidBirthday: z.coerce.date().optional(),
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
      .optional(),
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
      .optional(),
    earlyBirdPricePerPlayer: z
      .number()
      .min(0, "Early bird price per player must be at least 0")
      .optional(),
    currency: z
      .enum(Object.values(EventCurrency))
      .default(EventCurrency.PHP)
      .optional(),
    location: z.enum(Object.values(EventLocation)).optional(),
    maxValidBirthday: z.coerce.date().optional(),
    minValidBirthday: z.coerce.date().optional(),
    tournament: z.string().optional(),
    isDissolved: z.boolean().default(false).optional(),
    maxEntries: z
      .number()
      .min(0, "Max entries must not be less than 0.")
      .optional(),
  })
  .superRefine(async (data, ctx) => await refine({ data, ctx, type: "update" }))
