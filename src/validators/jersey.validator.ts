import { z } from "zod"
import { JerseySize, JerseyStatus } from "../types/jersey.interface.js"
import Player from "../models/player.model.js"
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
  // Check if player exists
  if (!(await Player.exists({ _id: data.player })))
    ctx.addIssue({
      code: "custom",
      path: ["player"],
      message: "Player does not exist",
    })

  // Check if tournament exists
  if (!(await Tournament.exists({ _id: data.tournament })))
    ctx.addIssue({
      code: "custom",
      path: ["tournament"],
      message: "Tournament does not exist",
    })
}

export const CreateJerseySchema = z
  .object({
    size: z.enum(Object.values(JerseySize)).nonoptional("Size is required"),
    statuses: z
      .array(
        z.object({
          status: z
            .enum(Object.values(JerseyStatus))
            .nonoptional("Status is required"),
          dateUpdated: z.coerce.date(),
        })
      )
      .default([]),
    player: z.string().nonempty("Player ID is required"),
    tournament: z.string().nonempty("Tournament ID is required"),
  })
  .superRefine(async (data, ctx) => await refine({ data, ctx, type: "create" }))

export const UpdateJerseySchema = z
  .object({
    _id: z.string().nonempty("User ID is required"),
    size: z.enum(Object.values(JerseySize)).optional(),
    statuses: z
      .array(
        z.object({
          status: z.enum(Object.values(JerseyStatus)).optional(),
          dateUpdated: z.coerce.date(),
        })
      )
      .default([]),
    player: z.string().optional(),
    tournament: z.string().optional(),
  })
  .superRefine(async (data, ctx) => await refine({ data, ctx, type: "update" }))
