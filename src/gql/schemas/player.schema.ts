import { gql } from "graphql-tag"

export default gql`
  enum PlayerLevel {
    BEGINNER
    G
    F
    E
    D
    C
    B
    A
    ADVANCED
    OPEN
  }

  type Level {
    level: PlayerLevel!
    dateLevelled: DateTime!
  }

  enum ValidDocumentType {
    BIRTH_CERTIFICATE
    BRGY_CERTIFICATE
    SCHOOL_ID
    EMPLOYEE_ID
    DRIVERS_LICENSE
    SSS_ID
    PHILHEALTH_ID
    TIN_ID
    PASSPORT
    UMID_ID
    PRC_ID
    NATIONAL_ID
    OTHERS
  }

  type ValidDocument {
    documentURL: String!
    documentType: ValidDocumentType!
    dateUploaded: String!
  }

  type Player {
    _id: ID!
    firstName: String!
    middleName: String
    lastName: String!
    suffix: String
    gender: Gender!
    birthDate: DateTime!
    email: String
    phoneNumber: String
    levels: [Level!]!
    validDocuments: [ValidDocument!]!
    videos: [Video]
    isActive: Boolean!
    createdAt: DateTime!
    updatedAt: DateTime!
  }

  input SuggestPlayersInput {
    firstName: String!
    lastName: String!
    birthDate: DateTime!
  }

  type PlayerSuggestion {
    _id: ID!
    fullName: String!
    firstName: String!
    middleName: String
    lastName: String!
    suffix: String
    birthDate: DateTime!
    email: String
    phoneNumber: String
    similarityScore: Float!
    matchReasons: [String!]!
  }

  type PlayerConnection {
    total: Int!
    pages: Int!
    edges: [PlayerEdge!]!
    pageInfo: PageInfo!
  }

  type PlayerNode {
    _id: ID!
    name: String!
    currentLevel: PlayerLevel
    gender: Gender!
    birthDate: DateTime!
    isActive: Boolean!
  }

  type PlayerEdge {
    node: PlayerNode!
    cursor: String!
  }

  input CreateLevelInput {
    level: PlayerLevel!
    dateLevelled: DateTime!
  }

  input CreateValidDocumentInput {
    documentURL: String!
    documentType: ValidDocumentType!
    dateUploaded: String!
  }

  input CreatePlayerInput {
    firstName: String!
    middleName: String
    lastName: String!
    suffix: String
    gender: Gender!
    birthDate: DateTime!
    email: String
    phoneNumber: String
    levels: [CreateLevelInput!]
    validDocuments: [CreateValidDocumentInput!]
  }

  input UpdateLevelInput {
    _id: ID
    level: PlayerLevel
    dateLevelled: String
  }

  input UpdateValidDocumentInput {
    documentURL: String
    documentType: ValidDocumentType
    dateUploaded: DateTime
  }

  input UpdatePlayerInput {
    _id: ID!
    firstName: String
    middleName: String
    lastName: String
    suffix: String
    gender: Gender
    birthDate: DateTime
    email: String
    phoneNumber: String
    levels: [CreateLevelInput]
    validDocuments: [CreateValidDocumentInput]
  }

  input BatchChangePlayerStatusInput {
    _ids: [ID!]!
    isActive: Boolean!
  }

  type Query {
    player(_id: ID!): Player!
    players(
      first: Int
      after: String
      search: String
      filter: [Filter]
      sort: Sort
    ): PlayerConnection!
    playerOptions: [Option!]!
    suggestPlayers(input: SuggestPlayersInput!): [PlayerSuggestion!]!
  }

  type Mutation {
    createPlayer(input: CreatePlayerInput!): Response!
    updatePlayer(input: UpdatePlayerInput!): Response!
    updateLevel(input: UpdateLevelInput): Response!
    changePlayerStatus(_id: ID!): Response!
    batchChangePlayerStatus(input: BatchChangePlayerStatusInput!): Response!
    deletePlayer(_id: ID!): Response!
  }

  enum PlayerEventType {
    CREATE
    UPDATE
    DELETE
    BATCH_UPDATE
  }

  type PlayerEvent {
    type: PlayerEventType!
    player: PlayerNode
    players: [PlayerNode]
  }

  type Subscription {
    playerChanged: PlayerEvent!
  }
`
