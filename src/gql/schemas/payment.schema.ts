import { gql } from "graphql-tag";

export default gql`
  enum PaymentStatus {
    SENT
    VERIFIED
    DUPLICATE
    REJECTED
    REFUNDED
    CANCELLED
  }

  enum TransferEntryStatus {
    PAYMENT_PENDING
    PAYMENT_PARTIALLY_PAID
    VERIFIED
    REJECTED
    CANCELLED
  }

  type PaymentStatusLog {
    status: PaymentStatus!
    date: DateTime!
    by: User
    reason: String
  }

  type EntryShortInfo {
    _id: ID!
    entryNumber: String!
    entryKey: String!
    transactions: [Transaction!]
    currentStatus: EntryStatus
  }

  type EntryList {
    entry: EntryShortInfo!
    isFullyPaid: Boolean!
  }

  input TransferPaymentInput {
    _id: ID!
    entryList: [EntryListInput!]!
    remarks: [RemarkInput!]
    oldEntriesStatus: TransferEntryStatus
  }

  type Payment {
    _id: ID!
    payerName: String!
    referenceNumber: String
    amount: Int!
    method: PaymentMethod
    statuses: [PaymentStatusLog!]
    proofOfPaymentURL: String!
    paymentDate: DateTime!
    remarks: [Remark]
    entryList: [EntryList]
  }

  type PaymentConnection {
    total: Int!
    pages: Int!
    edges: [PaymentEdge!]!
    pageInfo: PageInfo!
  }

  type EntryPlayerInfo {
    entryPlayer1: String
    entryPlayer2: String
    isFullyPaid: Boolean
  }

  type PaymentNode {
    _id: ID!
    payerName: String!
    referenceNumber: String
    amount: Int!
    method: PaymentMethod
    paymentDate: DateTime!
    currentStatus: PaymentStatus!
    entries: String
    entryList: [EntryList]
    appliedAmount: Float
    hasExcess: Boolean
    excessAmount: Float
    refundAmountForThisPayment: Float
    hasRefundsForThisPayment: Boolean
    netAmountForThisPayment: Float
  }

  type PaymentEdge {
    node: PaymentNode!
    cursor: String!
  }

  input EntryListInput {
    entry: [String!]!
    isFullyPaid: Boolean!
  }

  input PaymentStatusLogInput {
    status: PaymentStatus!
    date: DateTime!
    by: ID
  }

  input CreatePaymentInput {
    payerName: String!
    referenceNumber: String
    amount: Int!
    method: PaymentMethod!
    proofOfPaymentURL: String!
    paymentDate: DateTime!
    entryList: [EntryListInput!]
  }

  input UpdatePaymentInput {
    _id: ID!
    payerName: String!
    referenceNumber: String!
    amount: Int!
    method: PaymentMethod!
    statuses: [PaymentStatusLogInput!]
    proofOfPaymentURL: String!
    paymentDate: DateTime!
    remarks: [RemarkInput]
    entryList: [EntryListInput!]
  }

  type Query {
    payment(_id: ID!): Payment!
    payments(
      first: Int
      after: String
      search: String
      filter: [Filter]
      sort: Sort
    ): PaymentConnection!
    paymentsByEntryId(entryId: ID!): [Payment!]!
    checkDuplicateReference(referenceNumber: String!): [Payment!]!
    checkDuplicateReferenceInPublic(referenceNumber: String!): [Payment!]!
  }

  type Mutation {
    createPayment(input: CreatePaymentInput!): Response!
    createPaymentByAdmin(input: CreatePaymentInput!): Response!
    updatePayment(input: UpdatePaymentInput!): Response!
    transferPaymentToOtherEntry(input: TransferPaymentInput!): Response!
    verifyPayment(_id: ID!): Response!
    rejectPayment(_id: ID!, reason: String): Response!
    revertPayment(_id: ID!): Response!
    duplicatePayment(_id: ID!): Response!
    verifyPaymentEntry(_id: ID!, entryId: ID!): Response!
    rejectPaymentEntry(_id: ID!, entryId: ID!, reason: String): Response!
    revertPaymentEntry(_id: ID!, entryId: ID!): Response!
  }

  enum PaymentActionType {
    CREATE
    UPDATE
    TRANSFER
  }

  type PaymentAction {
    type: PaymentActionType!
    payment: PaymentNode
    payments: [PaymentNode]
  }

  type Subscription {
    paymentChanged: PaymentAction!
  }
`;
