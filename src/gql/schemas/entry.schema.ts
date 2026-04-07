import { gql } from "graphql-tag"

export default gql`
  enum EntryStatus {
    PENDING
    ASSIGNED
    LEVEL_PENDING
    LEVEL_APPROVED
    PAYMENT_PENDING
    PAYMENT_REJECTED
    PAYMENT_PARTIALLY_PAID
    PAYMENT_PAID
    PAYMENT_VERIFIED
    VERIFIED
    REJECTED
    CANCELLED
    
  }

  enum TransactionType {
    INITIAL_FEE
    BALANCE_PAYMENT
    REVERT_TRANSACTION
    REFUND_PAYMENT
  }

  enum RequirementType {
    ID
    PASSPORT
    BIRTH_CERTIFICATE
    VOTER_ID
    DRIVERS_LICENSE
    SCHOOL_ID
    MEDICAL_ID
    MILITARY_ID
    SOCIAL_SECURITY_CARD
    GOVERNMENT_ISSUED_ID
    OTHER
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
    validDocuments: [ValidDocument]
  }

  type EntryStatusLog {
    status: EntryStatus!
    date: DateTime!
    reason: String
    by: User
  }

  type StatusLog {
    status: String!
    date: DateTime!
    reason: String
    by: User
  }

  type Transaction {
    transactionId: String
    transactionType: TransactionType!
    pendingAmount: Float!
    amountChanged: Float!
    transactionDate: DateTime!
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
    transactions: [Transaction!]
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
  dateUpdated: DateTime!
  entryNumber: String!
  entryKey: String!
  playerList: PlayerList!
  eventName: String!
  tournamentName: String!
  club: String
  isInSoftware: Boolean!
  isEarlyBird: Boolean!
  currentStatus: EntryStatus!
  hasOverpayment: Boolean
  totalExcess: Float
  pendingAmount: Float
  latestPaymentAmount: Float
  totalRefundAmount: Float
  hasRefunds: Boolean
  totalPaid: Float
  transactions: [Transaction!]
}

  type EntryEdge {
    node: EntryNode!
    cursor: String!
  }

  input RequirementInput {
    type: RequirementType
    url: String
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
    validDocuments: [CreateValidDocumentInput]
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
    validDocuments: [CreateValidDocumentInput]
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
    validDocuments: [UpdateValidDocumentInput]
  }

  input UpdateEntryInput {
    _id: ID!
    event: ID
    club: String
    player1Entry: UpdatePlayerEntryInput
    player2Entry: UpdatePlayerEntryInput
    connectedPlayer1: ID
    connectedPlayer2: ID
    isInSoftware: Boolean
    isEarlyBird: Boolean
    isPlayer1New: Boolean
    isPlayer2New: Boolean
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
    validDocuments: Boolean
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

  input UpdateDocumentUrlInput {
  documentType: String!
  oldUrl: String!
  newUrl: String!
  playerType: String!
}

input UpdateDocumentUrlsInput {
  entryId: ID!
  player1Id: ID
  player2Id: ID
  updates: [UpdateDocumentUrlInput!]!
}


  type EventAmountDetails {
    amount: Float!
    deadline: DateTime!
    isEarlyBird: Boolean!
    entry: Entry!
  }

  input CancelEntryInput {
    _id: ID!
    reason: String!
  }

  type ShortPlayerInfo {
  firstName: String!
  lastName: String!
}

  type EntryOption {
    entryNumber: String!
    event: String!
    players: [ShortPlayerInfo]
  }

  type PaymentDetail {
    amount: Float!
    referenceNumber: String
    method: PaymentMethod
    date: DateTime!
  }

  type PaymentInfo {
    totalPaid: Float!
    currentPendingAmount: Float!
    refundableAmount: Float!
    latestPayment: PaymentDetail
    payments: [PaymentDetail!]!
  }

  type ExtendedEntryOption {
    entryNumber: String!
    eventName: String!
    players: [ShortPlayerInfo]
    currentStatus: EntryStatus
    remainingFee: Float!
    paymentInfo: PaymentInfo
  }

  type PaymentRemark {
    paymentId: ID!
    paymentReferenceNumber: String
    payerName: String!
    amount: Float!
    remark: String!
    date: DateTime!
    by: User
  }

  type VerifiedEntry {
    eventId: ID!
    eventName: String!
    totalEntries: Int!
    entryNumbers: [String]
  }

  type ExportEntriesResult {
    tournament: String!
    events: [ExportedEvent]
  }

  type ExportedEvent {
    eventName: String!
    total: Int!
    paid: Int!
    approved: Int!
    pending: Int!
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
    entryEventAmountDetails(referenceNumber: String!): EventAmountDetails
    entryStatusHistory(referenceNumber: String!): [StatusLog]
    activeRefundEntryOptions: [ExtendedEntryOption]
    activePaymentEntryOptions: [ExtendedEntryOption]
    paymentRemarksByEntryId(entryId: ID!): [PaymentRemark]
    verifiedEntriesByTournament(tournamentId: ID!): [VerifiedEntry]
    exportEntries(tournamentId: ID!): ExportEntriesResult
    entryCountByEvent(eventId: ID!): Int!
  }

  enum PaymentTransactionType {
    PAYMENT
    REFUND
    MOVE_ENTRY
  }

  type Mutation {
    registerEntry(input: RegisterEntryInput!): Response!
    createEntry(input: CreateEntryInput!): Response!
    assignPlayers(input: assignPlayersInput!): Response!
    updateEntry(input: UpdateEntryInput!): Response!
    deleteEntry(_id: ID!): Response!
    approveEntry(_id: ID!): Response!
    rejectEntry(input: CancelEntryInput!): Response!
    cancelEntry(input: CancelEntryInput!): Response!
    updateEntryDocumentUrls(input: UpdateDocumentUrlsInput!): Response!
  }

  enum EntryEventType {
    REGISTER
    CREATE
    UPDATE
    DELETE
    ASSIGN
    APPROVE
    PAID
    PARTIALLY_PAID
    REFUND
    VERIFIED
    REJECT
    CANCEL
  }

  type EntryEntry {
    type: EntryEventType!
    entry: EntryNode
    entries: [EntryNode]
  }

  type Subscription {
    entryChanged: EntryEntry!
  }
`
