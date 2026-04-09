import { endOfDay, startOfDay } from "date-fns"
import { GraphQLError } from "graphql"
import { Types, type PipelineStage } from "mongoose"
import { pubsub } from "../../conf/pubsub.js"
import { fromCursor, toCursor } from "../../helpers/cursor.js"
import { compose, validateAuth, validateInput } from "../../helpers/validate.js"
import Player from "../../models/player.model.js"
import type { IContext, IDataTableInput } from "../../types/shared.interface.js"
import { Role } from "../../types/user.interface.js"
import {
  CreatePlayerSchema,
  UpdatePlayerSchema,
} from "../../validators/player.validator.js"
import type {
  IPlayerInput,
  IUpdateLevelInput,
} from "../../types/player.interface.js"
import Video from "../../models/video.model.js"
import { calculateSimilarity } from "../../lib/player-similarity.js"

const SUB_TRIGGER = "PLAYER_CHANGED"

export default {
  Query: {
    player: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT, Role.LEVELLER],
      }),
    )(async (_: any, args: { _id: string }) => {
      try {
        const player = await Player.findById(args._id)
        if (!player)
          throw new GraphQLError("Player not found", {
            extensions: { code: "NOT_FOUND" },
          })
        const videos = await Video.find({ players: player._id })
        if (!videos)
          throw new GraphQLError("Videos not found", {
            extensions: { code: "NOT_FOUND" },
          })
        return {
          ...player.toObject(),
          videos,
        }
      } catch (error) {
        throw error
      }
    }),
    players: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT, Role.LEVELLER],
      }),
    )(
      async (
        _: any,
        { first, after, search, filter, sort }: IDataTableInput,
      ) => {
        try {
          const matchStage: Record<string, any> = {}

          // Handle global search
          if (search)
            matchStage.$or = [
              {
                $expr: {
                  $regexMatch: {
                    input: { $concat: ["$lastName", " ", "$firstName"] },
                    regex: search,
                    options: "i",
                  },
                },
              },
              { name: { $regex: search, $options: "i" } },
              { firstName: { $regex: search, $options: "i" } },
              { lastName: { $regex: search, $options: "i" } },
              { gender: { $regex: search, $options: "i" } },
            ]

          // Handle filters
          if (filter && filter.length)
            matchStage.$and = filter.map(({ key, value, type }) => {
              switch (type) {
                case "TEXT":
                  return { [key]: { $regex: value, $options: "i" } }
                case "NUMBER":
                  return { [key]: Number(value) }
                case "NUMBER_RANGE":
                  const [min, max] = value.split(",").map(Number)
                  return { [key]: { $gte: min, $lte: max } }
                case "DATE":
                  const date = new Date(value)
                  const startDate = startOfDay(date)
                  const endDate = endOfDay(date)
                  return { [key]: { $gte: startDate, $lte: endDate } }
                case "DATE_RANGE":
                  const [start, end] = value
                    .split(",")
                    .map((date) => new Date(date))
                  if (!start || !end) return
                  return {
                    [key]: {
                      $gte: startOfDay(start),
                      $lte: endOfDay(end),
                    },
                  }
                case "BOOLEAN":
                  return { [key]: value === "true" }
                default:
                  return
              }
            })

          // Handle Cursor Pagination (using _id as cursor)
          if (after) {
            // Decode the cursor
            const { type, id } = fromCursor(after)
            if (type !== "player") throw new Error("Invalid cursor")
            matchStage._id = {
              // If sort is provided, use it to determine the direction of pagination
              ...(sort && sort?.order === "ASC"
                ? { $gt: new Types.ObjectId(id) }
                : { $lt: new Types.ObjectId(id) }),
            }
          }

          // Aggregation Pipeline
          const pipeline: PipelineStage[] = [
            // Create a full name field for easier searching
            {
              $addFields: {
                name: { $concat: ["$firstName", " ", "$lastName"] },
                currentLevel: { $arrayElemAt: ["$levels.level", -1] },
              },
            },
            { $match: matchStage },
            {
              $sort: {
                ...(sort
                  ? { [sort.key]: sort.order === "ASC" ? 1 : -1 }
                  : { _id: -1 }), // Default to sorting by latest _id if no sort is provided
              },
            },
            { $limit: first + 1 },
            {
              $project: {
                name: 1,
                currentLevel: 1,
                gender: 1,
                birthDate: 1,
                isActive: 1,
              },
            },
          ]

          // Fetch from DB
          let data = await Player.aggregate(pipeline)

          const edges = data.slice(0, first).map((edge) => ({
            node: edge,
            // Encode the cursor
            cursor: toCursor("player", edge._id.toString()),
          }))

          // Get total count (remove id and count all documents that match other criteria)
          const total = await Player.aggregate([
            {
              $match: (() => {
                const { _id, ...rest } = matchStage
                return rest
              })(),
            },
            { $count: "total" },
          ]).then((res) => (res[0] ? res[0].total : 0))

          return {
            total,
            pages: Math.ceil(total / first),
            edges,
            pageInfo: {
              endCursor: edges.length
                ? (edges[edges.length - 1]?.cursor ?? null)
                : null,
              hasNextPage: data.length > first,
            },
          }
        } catch (error) {
          throw error
        }
      },
    ),
    playerOptions: compose(validateAuth())(async () => {
      try {
        const players = await Player.find().select("_id firstName lastName")
        if (!players)
          throw new GraphQLError("Players not found", {
            extensions: { code: "NOT_FOUND" },
          })

        return players.map((val) => ({
          label: `${val.firstName} ${val.lastName}`,
          value: val._id,
        }))
      } catch (error) {
        throw error
      }
    }),
    // suggestPlayers: compose(
    //   validateAuth({
    //     allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
    //   })
    // )(async (_: any, args: {
    //   input: {
    //     firstName: string;
    //     lastName: string;
    //     birthDate: Date;
    //   }
    // }) => {
    //   try {
    //     const { firstName, lastName, birthDate } = args.input;

    //     const birthDateObj = new Date(birthDate);
    //     const startOfBirthDate = startOfDay(birthDateObj);
    //     const endOfBirthDate = endOfDay(birthDateObj);

    //     const searchConditions: any[] = [];

    //     searchConditions.push({
    //       $and: [
    //         { firstName: { $regex: `^${firstName}$`, $options: 'i' } },
    //         { lastName: { $regex: `^${lastName}$`, $options: 'i' } }
    //       ]
    //     });

    //     searchConditions.push({
    //       $and: [
    //         { firstName: { $regex: `^${lastName}$`, $options: 'i' } },
    //         { lastName: { $regex: `^${firstName}$`, $options: 'i' } }
    //       ]
    //     });

    //     searchConditions.push({
    //       $and: [
    //         { firstName: { $regex: firstName, $options: 'i' } },
    //         { lastName: { $regex: lastName, $options: 'i' } }
    //       ]
    //     });

    //     searchConditions.push({
    //       $and: [
    //         { firstName: { $regex: lastName, $options: 'i' } },
    //         { lastName: { $regex: firstName, $options: 'i' } }
    //       ]
    //     });

    //     searchConditions.push({
    //       $or: [
    //         { firstName: { $regex: `^${firstName}$`, $options: 'i' } },
    //         { birthDate: { $gte: startOfBirthDate, $lte: endOfBirthDate } }
    //       ]
    //     });

    //     searchConditions.push({
    //       $or: [
    //         { lastName: { $regex: `^${lastName}$`, $options: 'i' } },
    //         { birthDate: { $gte: startOfBirthDate, $lte: endOfBirthDate } }
    //       ]
    //     });

    //     searchConditions.push({
    //       birthDate: { $gte: startOfBirthDate, $lte: endOfBirthDate },
    //       $or: [
    //         { firstName: { $regex: firstName, $options: 'i' } },
    //         { lastName: { $regex: lastName, $options: 'i' } }
    //       ]
    //     });

    //     searchConditions.push({
    //       birthDate: { $gte: startOfBirthDate, $lte: endOfBirthDate }
    //     });

    //     searchConditions.push({
    //       firstName: { $regex: `^${firstName}$`, $options: 'i' }
    //     });

    //     searchConditions.push({
    //       lastName: { $regex: `^${lastName}$`, $options: 'i' }
    //     });

    //     const potentialDuplicates = await Player.find({
    //       $or: searchConditions,
    //       isActive: true
    //     })
    //       .limit(20)
    //       .sort({ createdAt: -1 });

    //     const calculateSimilarity = (str1: string, str2: string): number => {
    //       if (!str1 || !str2) return 0;

    //       const s1 = str1.toLowerCase().trim();
    //       const s2 = str2.toLowerCase().trim();

    //       if (s1 === s2) return 100;

    //       const longer = s1.length > s2.length ? s1 : s2;
    //       const shorter = s1.length > s2.length ? s2 : s1;

    //       const matchingWindow = Math.floor(longer.length / 2) - 1;
    //       let matches = 0;
    //       let transpositions = 0;
    //       const matched1 = new Array(s1.length).fill(false);
    //       const matched2 = new Array(s2.length).fill(false);

    //       for (let i = 0; i < s1.length; i++) {
    //         const start = Math.max(0, i - matchingWindow);
    //         const end = Math.min(i + matchingWindow + 1, s2.length);

    //         for (let j = start; j < end; j++) {
    //           if (!matched2[j] && s1[i] === s2[j]) {
    //             matched1[i] = true;
    //             matched2[j] = true;
    //             matches++;
    //             break;
    //           }
    //         }
    //       }

    //       if (matches === 0) return 0;

    //       let k = 0;
    //       for (let i = 0; i < s1.length; i++) {
    //         if (matched1[i]) {
    //           while (!matched2[k]) k++;
    //           if (s1[i] !== s2[k]) transpositions++;
    //           k++;
    //         }
    //       }

    //       transpositions /= 2;

    //       const jaro = (
    //         (matches / s1.length) +
    //         (matches / s2.length) +
    //         ((matches - transpositions) / matches)
    //       ) / 3;

    //       let prefix = 0;
    //       for (let i = 0; i < Math.min(4, s1.length, s2.length); i++) {
    //         if (s1[i] === s2[i]) prefix++;
    //         else break;
    //       }

    //       const winkler = jaro + (prefix * 0.1 * (1 - jaro));
    //       return Math.round(winkler * 100);
    //     };

    //     const areDatesEqual = (date1: Date, date2: Date): boolean => {
    //       return date1.getFullYear() === date2.getFullYear() &&
    //         date1.getMonth() === date2.getMonth() &&
    //         date1.getDate() === date2.getDate();
    //     };

    //     const suggestions = await Promise.all(potentialDuplicates.map(async (player) => {
    //       let score = 0;
    //       const matchReasons: string[] = [];

    //       const firstNameSimilarity = calculateSimilarity(player.firstName, firstName);
    //       const lastNameSimilarity = calculateSimilarity(player.lastName, lastName);

    //       const firstNameAsLastName = calculateSimilarity(player.firstName, lastName);
    //       const lastNameAsFirstName = calculateSimilarity(player.lastName, firstName);

    //       const playerBirthDate = new Date(player.birthDate);
    //       const exactBirthdayMatch = areDatesEqual(playerBirthDate, birthDateObj);

    //       if (firstNameSimilarity === 100 && lastNameSimilarity === 100) {
    //         score += 60;
    //         matchReasons.push("Exact name match");
    //       } else if (firstNameAsLastName === 100 && lastNameAsFirstName === 100) {
    //         score += 60;
    //         matchReasons.push("Exact name match (swapped)");
    //       } else if (firstNameSimilarity >= 80 && lastNameSimilarity >= 80) {
    //         score += 45;
    //         matchReasons.push("Strong name match");
    //       } else if (firstNameAsLastName >= 80 && lastNameAsFirstName >= 80) {
    //         score += 45;
    //         matchReasons.push("Strong name match (swapped)");
    //       } else {
    //         if (firstNameSimilarity >= 70) {
    //           score += 25;
    //           matchReasons.push("First name match");
    //         }
    //         if (lastNameSimilarity >= 70) {
    //           score += 25;
    //           matchReasons.push("Last name match");
    //         }
    //       }

    //       if (exactBirthdayMatch) {
    //         score += 35;
    //         if (!matchReasons.some(r => r.includes("birthday"))) {
    //           matchReasons.push("Exact birthday match");
    //         }
    //       }

    //       if (player.middleName && player.middleName.trim()) {
    //         score += 5;
    //       }

    //       score = Math.min(score, 100);

    //       if (score < 15) {
    //         score = 15;
    //         if (matchReasons.length === 0) {
    //           matchReasons.push("Potential match");
    //         }
    //       }

    //       const matchCategory =
    //         (firstNameSimilarity === 100 && lastNameSimilarity === 100) ? "EXACT_NAME" :
    //           (firstNameAsLastName === 100 && lastNameAsFirstName === 100) ? "EXACT_SWAPPED" :
    //             (firstNameSimilarity >= 80 && lastNameSimilarity >= 80) ? "STRONG_NAME" :
    //               (firstNameAsLastName >= 80 && lastNameAsFirstName >= 80) ? "STRONG_SWAPPED" :
    //                 (exactBirthdayMatch && (firstNameSimilarity >= 50 || lastNameSimilarity >= 50)) ? "BIRTHDAY_NAME" :
    //                   exactBirthdayMatch ? "BIRTHDAY_ONLY" : "WEAK_MATCH";

    //       return {
    //         _id: player._id,
    //         fullName: `${player.firstName} ${player.lastName}`,
    //         firstName: player.firstName,
    //         middleName: player.middleName,
    //         lastName: player.lastName,
    //         suffix: player.suffix,
    //         birthDate: player.birthDate,
    //         email: player.email,
    //         phoneNumber: player.phoneNumber,
    //         similarityScore: score,
    //         matchReasons: matchReasons.length > 0 ? matchReasons : ["Potential match"],
    //         matchCategory: matchCategory
    //       };
    //     }));

    //     const uniqueSuggestions = suggestions.reduce((acc: any[], current) => {
    //       const existing = acc.find(item => item._id === current._id);
    //       if (!existing) {
    //         acc.push(current);
    //       } else {
    //         if (current.similarityScore > existing.similarityScore) {
    //           const index = acc.findIndex(item => item._id === current._id);
    //           acc[index] = current;
    //         }
    //       }
    //       return acc;
    //     }, []);

    //     const categoryPriority = {
    //       "EXACT_NAME": 1,
    //       "EXACT_SWAPPED": 2,
    //       "STRONG_NAME": 3,
    //       "STRONG_SWAPPED": 4,
    //       "BIRTHDAY_NAME": 5,
    //       "BIRTHDAY_ONLY": 6,
    //       "WEAK_MATCH": 7
    //     };

    //     const sortedSuggestions = uniqueSuggestions.sort((a, b) => {
    //       const categoryDiff = categoryPriority[a.matchCategory] - categoryPriority[b.matchCategory];
    //       if (categoryDiff !== 0) return categoryDiff;

    //       if (b.similarityScore !== a.similarityScore) {
    //         return b.similarityScore - a.similarityScore;
    //       }

    //       return 0;
    //     });

    //     const topThreeSuggestions = sortedSuggestions.slice(0, 3);

    //     return topThreeSuggestions;

    //   } catch (error) {
    //     console.error("Error suggesting players:", error);
    //     throw error;
    //   }
    // }),
    suggestPlayers: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN, Role.ORGANIZER, Role.SUPPORT],
      }),
    )(
      async (
        _: any,
        args: {
          input: {
            firstName: string
            lastName: string
            birthDate: Date
          }
        },
      ) => {
        try {
          const { firstName, lastName, birthDate } = args.input

          const birthDateObj = new Date(birthDate)
          const startOfBirthDate = startOfDay(birthDateObj)
          const endOfBirthDate = endOfDay(birthDateObj)

          const searchConditions: any[] = []

          searchConditions.push({
            $and: [
              { firstName: { $regex: `^${firstName}$`, $options: "i" } },
              { lastName: { $regex: `^${lastName}$`, $options: "i" } },
            ],
          })

          searchConditions.push({
            $and: [
              { firstName: { $regex: `^${lastName}$`, $options: "i" } },
              { lastName: { $regex: `^${firstName}$`, $options: "i" } },
            ],
          })

          searchConditions.push({
            $and: [
              { firstName: { $regex: firstName, $options: "i" } },
              { lastName: { $regex: lastName, $options: "i" } },
            ],
          })

          searchConditions.push({
            $and: [
              { firstName: { $regex: lastName, $options: "i" } },
              { lastName: { $regex: firstName, $options: "i" } },
            ],
          })

          searchConditions.push({
            lastName: { $regex: `^${lastName}$`, $options: "i" },
          })

          searchConditions.push({
            lastName: { $regex: lastName, $options: "i" },
          })

          const potentialDuplicates = await Player.find({
            $or: searchConditions,
            isActive: true,
          })
            .limit(20)
            .sort({ createdAt: -1 })

          const calculateSimilarity = (str1: string, str2: string): number => {
            if (!str1 || !str2) return 0

            const s1 = str1.toLowerCase().trim()
            const s2 = str2.toLowerCase().trim()

            if (s1 === s2) return 100

            const longer = s1.length > s2.length ? s1 : s2
            const shorter = s1.length > s2.length ? s2 : s1

            const matchingWindow = Math.floor(longer.length / 2) - 1
            let matches = 0
            let transpositions = 0
            const matched1 = new Array(s1.length).fill(false)
            const matched2 = new Array(s2.length).fill(false)

            for (let i = 0; i < s1.length; i++) {
              const start = Math.max(0, i - matchingWindow)
              const end = Math.min(i + matchingWindow + 1, s2.length)

              for (let j = start; j < end; j++) {
                if (!matched2[j] && s1[i] === s2[j]) {
                  matched1[i] = true
                  matched2[j] = true
                  matches++
                  break
                }
              }
            }

            if (matches === 0) return 0

            let k = 0
            for (let i = 0; i < s1.length; i++) {
              if (matched1[i]) {
                while (!matched2[k]) k++
                if (s1[i] !== s2[k]) transpositions++
                k++
              }
            }

            transpositions /= 2

            const jaro =
              (matches / s1.length +
                matches / s2.length +
                (matches - transpositions) / matches) /
              3

            let prefix = 0
            for (let i = 0; i < Math.min(4, s1.length, s2.length); i++) {
              if (s1[i] === s2[i]) prefix++
              else break
            }

            const winkler = jaro + prefix * 0.1 * (1 - jaro)
            return Math.round(winkler * 100)
          }

          const areDatesEqual = (date1: Date, date2: Date): boolean => {
            return (
              date1.getFullYear() === date2.getFullYear() &&
              date1.getMonth() === date2.getMonth() &&
              date1.getDate() === date2.getDate()
            )
          }

          const suggestions = await Promise.all(
            potentialDuplicates.map(async (player) => {
              let score = 0
              const matchReasons: string[] = []

              const firstNameSimilarity = calculateSimilarity(
                player.firstName,
                firstName,
              )
              const lastNameSimilarity = calculateSimilarity(
                player.lastName,
                lastName,
              )

              const firstNameAsLastName = calculateSimilarity(
                player.firstName,
                lastName,
              )
              const lastNameAsFirstName = calculateSimilarity(
                player.lastName,
                firstName,
              )

              const playerBirthDate = new Date(player.birthDate)
              const exactBirthdayMatch = areDatesEqual(
                playerBirthDate,
                birthDateObj,
              )

              let hasLastNameMatch = false
              let hasFirstNameMatch = false
              let hasFullNameMatch = false

              if (firstNameSimilarity === 100 && lastNameSimilarity === 100) {
                score += 60
                matchReasons.push("Exact name match")
                hasFullNameMatch = true
                hasFirstNameMatch = true
                hasLastNameMatch = true
              } else if (
                firstNameAsLastName === 100 &&
                lastNameAsFirstName === 100
              ) {
                score += 60
                matchReasons.push("Exact name match (swapped)")
                hasFullNameMatch = true
                hasFirstNameMatch = true
                hasLastNameMatch = true
              } else if (
                firstNameSimilarity >= 80 &&
                lastNameSimilarity >= 80
              ) {
                score += 45
                matchReasons.push("Strong name match")
                hasFullNameMatch = true
                hasFirstNameMatch = true
                hasLastNameMatch = true
              } else if (
                firstNameAsLastName >= 80 &&
                lastNameAsFirstName >= 80
              ) {
                score += 45
                matchReasons.push("Strong name match (swapped)")
                hasFullNameMatch = true
                hasFirstNameMatch = true
                hasLastNameMatch = true
              } else {
                if (lastNameSimilarity >= 70) {
                  score += 25
                  matchReasons.push("Last name match")
                  hasLastNameMatch = true
                }

                if (firstNameSimilarity >= 70 && lastNameSimilarity >= 50) {
                  score += 25
                  matchReasons.push("First name match")
                  hasFirstNameMatch = true
                }
              }

              if (exactBirthdayMatch) {
                const canAddBirthdayPoints =
                  hasLastNameMatch || hasFullNameMatch

                if (canAddBirthdayPoints) {
                  score += 35
                  matchReasons.push("Exact birthday match")
                }
              }

              if (player.middleName && player.middleName.trim() && score > 0) {
                score += 5
              }

              score = Math.min(score, 100)

              const hasMeaningfulMatch = hasLastNameMatch || hasFullNameMatch

              if (!hasMeaningfulMatch || score < 15) {
                return null
              }

              if (matchReasons.length === 0 && score >= 15) {
                matchReasons.push("Potential match")
              }

              const matchCategory =
                firstNameSimilarity === 100 && lastNameSimilarity === 100
                  ? "EXACT_NAME"
                  : firstNameAsLastName === 100 && lastNameAsFirstName === 100
                    ? "EXACT_SWAPPED"
                    : firstNameSimilarity >= 80 && lastNameSimilarity >= 80
                      ? "STRONG_NAME"
                      : firstNameAsLastName >= 80 && lastNameAsFirstName >= 80
                        ? "STRONG_SWAPPED"
                        : exactBirthdayMatch && lastNameSimilarity >= 70
                          ? "BIRTHDAY_LASTNAME" // New category
                          : exactBirthdayMatch && hasFullNameMatch
                            ? "BIRTHDAY_FULLNAME" // New category
                            : "NAME_ONLY"

              return {
                _id: player._id,
                fullName: `${player.firstName} ${player.lastName}`,
                firstName: player.firstName,
                middleName: player.middleName,
                lastName: player.lastName,
                suffix: player.suffix,
                birthDate: player.birthDate,
                email: player.email,
                phoneNumber: player.phoneNumber,
                similarityScore: score,
                matchReasons,
                matchCategory: matchCategory,
              }
            }),
          )

          const validSuggestions = suggestions.filter(
            (suggestion) => suggestion !== null,
          )

          const uniqueSuggestions = validSuggestions.reduce(
            (acc: any[], current) => {
              const existing = acc.find((item) => item._id === current._id)
              if (!existing) {
                acc.push(current)
              } else {
                if (current.similarityScore > existing.similarityScore) {
                  const index = acc.findIndex(
                    (item) => item._id === current._id,
                  )
                  acc[index] = current
                }
              }
              return acc
            },
            [],
          )

          const categoryPriority = {
            EXACT_NAME: 1,
            EXACT_SWAPPED: 2,
            STRONG_NAME: 3,
            STRONG_SWAPPED: 4,
            BIRTHDAY_FULLNAME: 5,
            BIRTHDAY_LASTNAME: 6,
            NAME_ONLY: 7,
          }

          const sortedSuggestions = uniqueSuggestions.sort((a, b) => {
            const categoryDiff =
              categoryPriority[a.matchCategory] -
              categoryPriority[b.matchCategory]
            if (categoryDiff !== 0) return categoryDiff

            if (b.similarityScore !== a.similarityScore) {
              return b.similarityScore - a.similarityScore
            }

            return 0
          })

          const topThreeSuggestions = sortedSuggestions.slice(0, 3)

          return topThreeSuggestions
        } catch (error) {
          console.error("Error suggesting players:", error)
          throw error
        }
      },
    ),
  },
  Mutation: {
    createPlayer: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN],
      }),
      validateInput(CreatePlayerSchema),
    )(async (_: any, args: { input: IPlayerInput }) => {
      try {
        const player = await Player.create(args.input)
        pubsub.publish(SUB_TRIGGER, {
          playerChanged: {
            type: "CREATE",
            player: {
              _id: player._id,
              name: `${player.firstName} ${player.lastName}`,
              currentLevel: !!(
                player?.levels &&
                player.levels.length &&
                player.levels[player.levels.length - 1]
              )
                ? player.levels[player.levels.length - 1]?.level
                : null,
              gender: player.gender,
              birthDate: player.birthDate,
              isActive: player.isActive,
            },
          },
        })
        return {
          ok: true,
          message: "Player created successfully",
        }
      } catch (error) {
        throw error
      }
    }),
    updatePlayer: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN],
      }),
      validateInput(UpdatePlayerSchema),
    )(async (_: any, args: { input: IPlayerInput }) => {
      try {
        const player = await Player.findByIdAndUpdate(
          args.input._id,
          args.input,
          {
            new: true,
          },
        )
        if (!player)
          throw new GraphQLError("Player not found", {
            extensions: { code: "NOT_FOUND" },
          })
        pubsub.publish(SUB_TRIGGER, {
          playerChanged: {
            type: "UPDATE",
            player: {
              _id: player._id,
              name: `${player.firstName} ${player.lastName}`,
              currentLevel: !!(
                player?.levels &&
                player.levels.length &&
                player.levels[player.levels.length - 1]
              )
                ? player.levels[player.levels.length - 1]?.level
                : null,
              gender: player.gender,
              birthDate: player.birthDate,
              isActive: player.isActive,
            },
          },
        })
        return {
          ok: true,
          message: "Player updated successfully",
        }
      } catch (error) {
        throw error
      }
    }),
    updateLevel: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN],
      }),
    )(async (_: any, args: { input: IUpdateLevelInput }) => {
      try {
        const player = await Player.findByIdAndUpdate(
          args.input._id,
          {
            $push: {
              levels: {
                level: args.input.level,
                dateLevelled: args.input.dateLevelled,
              },
            },
          },
          {
            new: true,
          },
        )
        if (!player)
          throw new GraphQLError("Player not found", {
            extensions: { code: "NOT_FOUND" },
          })
        pubsub.publish(SUB_TRIGGER, {
          playerChanged: {
            type: "UPDATE",
            player: {
              _id: player._id,
              name: `${player.firstName} ${player.lastName}`,
              currentLevel: !!(
                player?.levels &&
                player.levels.length &&
                player.levels[player.levels.length - 1]
              )
                ? player.levels[player.levels.length - 1]?.level
                : null,
              gender: player.gender,
              birthDate: player.birthDate,
              isActive: player.isActive,
            },
          },
        })
        return {
          ok: true,
          message: "Player updated successfully",
        }
      } catch (error) {
        throw error
      }
    }),
    changePlayerStatus: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN],
      }),
    )(async (_: any, args: { _id: string }, ctx: IContext) => {
      try {
        const player = await Player.findById(args._id).then(async (player) => {
          if (!player)
            throw new GraphQLError("User not found", {
              extensions: { code: "NOT_FOUND" },
            })
          player.isActive = !player.isActive
          await player.save()
          return player
        })
        if (ctx.user?._id.toString() === args._id) {
          throw new GraphQLError("You cannot change your own account status.", {
            extensions: { code: "FORBIDDEN" },
          })
        }
        pubsub.publish(SUB_TRIGGER, {
          playerChanged: {
            type: "UPDATE",
            player: {
              _id: player._id,
              name: `${player.firstName} ${player.lastName}`,
              currentLevel: !!(
                player?.levels &&
                player.levels.length &&
                player.levels[player.levels.length - 1]
              )
                ? player.levels[player.levels.length - 1]?.level
                : null,
              gender: player.gender,
              birthDate: player.birthDate,
              isActive: player.isActive,
            },
          },
        })
        return {
          ok: true,
          message: `Player (${player.firstName} ${player.lastName}) ${player.isActive ? "activated" : "deactivated"} successfully.`,
        }
      } catch (error) {
        throw error
      }
    }),
    batchChangePlayerStatus: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN],
      }),
    )(
      async (
        _: any,
        args: { input: { _ids: string[]; isActive: boolean } },
        ctx: IContext,
      ) => {
        try {
          const filteredIds = args.input._ids.filter(
            (id) => id !== ctx.user?._id.toString(),
          )

          await Player.updateMany(
            { _id: { $in: filteredIds } },
            { $set: { isActive: args.input.isActive } },
          )

          const players = await Player.find({ _id: { $in: filteredIds } })

          pubsub.publish(SUB_TRIGGER, {
            playerChanged: {
              type: "BATCH_UPDATE",
              players: players.map((player) => ({
                _id: player._id,
                name: `${player.firstName} ${player.lastName}`,
                currentLevel: !!(
                  player?.levels &&
                  player.levels.length &&
                  player.levels[player.levels.length - 1]
                )
                  ? player.levels[player.levels.length - 1]?.level
                  : null,
                gender: player.gender,
                birthDate: player.birthDate,
                isActive: player.isActive,
              })),
            },
          })

          return {
            ok: true,
            message: `Players (${players.map((u) => `${u.firstName} ${u.lastName}`).join(", ")}) account(s) ${args.input.isActive ? "activated" : "deactivated"} successfully.`,
          }
        } catch (error) {
          throw error
        }
      },
    ),
    deletePlayer: compose(
      validateAuth({
        allowedRoles: [Role.ADMIN],
      }),
    )(async (_: any, args: { _id: string }) => {
      try {
        const player = await Player.findByIdAndDelete(args._id)
        if (!player)
          throw new GraphQLError("Player not found", {
            extensions: { code: "NOT_FOUND" },
          })
        pubsub.publish(SUB_TRIGGER, {
          playerChanged: {
            type: "DELETE",
            player: {
              _id: player._id,
              name: `${player.firstName} ${player.lastName}`,
              currentLevel: !!(
                player?.levels &&
                player.levels.length &&
                player.levels[player.levels.length - 1]
              )
                ? player.levels[player.levels.length - 1]?.level
                : null,
              gender: player.gender,
              birthDate: player.birthDate,
              isActive: player.isActive,
            },
          },
        })
        return {
          ok: true,
          message: "Player deleted successfully",
        }
      } catch (error) {
        throw error
      }
    }),
  },
  Subscription: {
    playerChanged: {
      subscribe: () => pubsub.asyncIterableIterator(SUB_TRIGGER),
    },
  },
}
