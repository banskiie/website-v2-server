import { gql } from "graphql-tag"

export default gql`
  enum EntryStatus {
    PENDING
    ASSIGNED
    LEVEL_PENDING
    LEVEL_APPROVED
    PAYMENT_PENDING
    PAYMENT_PARTIALLY_PAID
    PAYMENT_PAID
    PAYMENT_VERIFIED
    VERIFIED
    REJECTED
    CANCELLED
  }

  type PlayerEntry {
    firstName: String!
    middleName: String
    lastName: String!
    suffix: String
    gender: Gender!
    birthDate: DateTime!
    email: String!
    phoneNumber: String!
    jerseySize: JerseySize
  }

  type EntryStatusLog {
    status: EntryStatus!
    date: DateTime!
    reason: String
    by: User
  }

  type Entry {
    _id: ID!
    entryNumber: String!
    entryKey: String!
    event: Event!
    club: String
    player1Entry: PlayerEntry!
    player2Entry: PlayerEntry
    connectedPlayer1: Player
    connectedPlayer2: Player
    isInSoftware: Boolean!
    isEarlyBird: Boolean!
    statuses: [EntryStatusLog!]!
    remarks: [Remark!]
    tournament: Tournament!
  }

  type EntryConnection {
    total: Int!
    pages: Int!
    edges: [EntryEdge!]!
    pageInfo: PageInfo!
  }

  type PlayerList {
    player1Name: String!
    player2Name: String
  }

  type EntryNode {
    _id: ID!
    entryNumber: String!
    playerList: PlayerList!
    eventName: String!
    tournamentName: String!
    club: String
    isInSoftware: Boolean!
    isEarlyBird: Boolean!
    currentStatus: EntryStatus!
  }

  type EntryEdge {
    node: EntryNode!
    cursor: String!
  }

  input NewPlayerEntryInput {
    firstName: String!
    middleName: String
    lastName: String!
    suffix: String
    gender: Gender!
    birthDate: DateTime!
    email: String!
    phoneNumber: String!
    jerseySize: JerseySize
  }

  input RegisterEntryInput {
    event: ID!
    club: String
    player1Entry: NewPlayerEntryInput!
    player2Entry: NewPlayerEntryInput
  }

  input CreateEntryInput {
    event: ID!
    club: String
    player1Entry: NewPlayerEntryInput!
    player2Entry: NewPlayerEntryInput
    isInSoftware: Boolean!
    isEarlyBird: Boolean!
    connectedPlayer1: ID
    connectedPlayer2: ID
    isPlayer1New: Boolean!
    isPlayer2New: Boolean
    migratePlayer1Data: migratePlayerDataInput
    migratePlayer2Data: migratePlayerDataInput
  }

  input UpdatePlayerEntryInput {
    firstName: String
    middleName: String
    lastName: String
    gender: Gender
    suffix: String
    birthDate: DateTime
    email: String
    phoneNumber: String
    jerseySize: JerseySize
  }

  input UpdateEntryInput {
    _id: ID!
    event: ID
    club: String
    player1Entry: UpdatePlayerEntryInput
    player2Entry: UpdatePlayerEntryInput
    isInSoftware: Boolean
    isEarlyBird: Boolean
    connectedPlayer1: ID
    connectedPlayer2: ID
    isPlayer1New: Boolean!
    isPlayer2New: Boolean
    migratePlayer1Data: migratePlayerDataInput
    migratePlayer2Data: migratePlayerDataInput
  }

  input migratePlayerDataInput {
    firstName: Boolean
    middleName: Boolean
    lastName: Boolean
    gender: Boolean
    suffix: Boolean
    birthDate: Boolean
    email: Boolean
    phoneNumber: Boolean
  }

  input assignPlayersInput {
    entry: ID!
    isPlayer1New: Boolean!
    isPlayer2New: Boolean
    connectedPlayer1: ID
    connectedPlayer2: ID
    migratePlayer1Data: migratePlayerDataInput
    migratePlayer2Data: migratePlayerDataInput
  }

  type EventAmountDetails {
    amount: Float!
    deadline: DateTime!
    isEarlyBird: Boolean!
  }

  input CancelEntryInput {
    _id: ID!
    reason: String!
  }

  type Query {
    entry(_id: ID!): Entry!
    entries(
      first: Int
      after: String
      search: String
      filter: [Filter]
      sort: Sort
    ): EntryConnection!
    # New Queries
    entryEventAmountDetails(referenceNumber: String!): EventAmountDetails
    entryStatusHistory(referenceNumber: String!): [EntryStatusLog]
  }

  input PaymentTransactionInput {
    amount: Float! # + / -
    method: PaymentMethod!
    payment: ID
    refund: ID
    moveEntry: ID
    date: DateTime!
  }

  type Mutation {
    registerEntry(input: RegisterEntryInput!): Response!
    createEntry(input: CreateEntryInput!): Response!
    assignPlayers(input: assignPlayersInput!): Response!
    updateEntry(input: UpdateEntryInput!): Response!
    deleteEntry(_id: ID!): Response!
    # New Mutations
    approveEntry(_id: ID!): Response!
    rejectEntry(input: CancelEntryInput!): Response!
    cancelEntry(input: CancelEntryInput!): Response!
    createPaymentTransaction(input: PaymentTransactionInput!): Response!
  }

  enum EntryEntryType {
    REGISTER
    CREATE
    UPDATE
    DELETE
    ASSIGN
    APPROVE
    REJECT
    CANCEL
  }

  type EntryEntry {
    type: EntryEntryType!
    entry: Entry!
  }

  type Subscription {
    entryChanged: EntryEntry!
  }
`
