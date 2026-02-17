import { gql } from "graphql-tag"

export default gql`
  type Refund {
    _id: ID!
    payerName: String!
    referenceNumber: String
    amount: Int!
    method: PaymentMethod
    proofOfRefundURL: String!
    refundDate: DateTime!
    remarks: [Remark]
    entryList: [Entry]
    uploadedBy: User!
  }

  type RefundConnection {
    total: Int!
    pages: Int!
    edges: [RefundEdge!]!
    pageInfo: PageInfo!
  }

  type RefundNode {
    _id: ID!
    payerName: String!
    referenceNumber: String
    amount: Int!
    method: PaymentMethod
    refundDate: DateTime!
    entries: String
  }

  type RefundEdge {
    node: RefundNode!
    cursor: String!
  }

  input CreateRefundInput {
    payerName: String!
    referenceNumber: String
    amount: Int!
    method: PaymentMethod!
    proofOfRefundURL: String!
    refundDate: DateTime!
    entryList: [String]
  }

  input UpdateRefundInput {
    _id: ID!
    payerName: String
    referenceNumber: String
    amount: Int
    method: PaymentMethod
    proofOfRefundURL: String
    refundDate: DateTime
    entryList: [String]
  }

  type Query {
    refund(_id: ID!): Refund!
    refunds(
      first: Int
      after: String
      search: String
      filter: [Filter]
      sort: Sort
    ): RefundConnection!
    checkDuplicateReferenceRefund(referenceNumber: String!): [Refund!]!
  }

  type Mutation {
    createRefund(input: CreateRefundInput!): Response!
    updateRefund(input: UpdateRefundInput!): Response!
  }

  enum RefundActionType {
    CREATE
    UPDATE
  }

  type RefundAction {
    type: RefundActionType!
    refund: RefundNode
    refunds: [RefundNode]
  }

  type Subscription {
    refundChanged: RefundAction!
  }
`