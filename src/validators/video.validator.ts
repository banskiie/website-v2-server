import { z } from "zod"

export const UploadVideoSchema = z.object({
  title: z.string().nonempty("Title is required"),
  players: z.array(z.string().nonempty("Player ID is required")).optional(),
  descriptions: z.string().optional(),
  youtubeId: z.string().nonempty("YouTube ID is required"),
  youtubeUrl: z.url("Invalid URL").nonempty("URL is required"),
})
