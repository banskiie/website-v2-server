import { gql } from "graphql-tag"

export default gql`
  enum JerseyStatus {
    PENDING
    PAID
    CLAIMED
    CANCELLED
  }

  enum JerseySize {
    XXS
    XS
    S
    M
    L
    XL
    XXL
    XXXL
    XXXXL
    XXXXXL
  }

  type JerseyStatusLog {
    status: JerseyStatus!
    dateUpdated: DateTime!
  }

  type Jersey {
    _id: ID!
    size: JerseySize!
    statuses: [JerseyStatusLog!]!
    player: Player!
    tournament: Tournament!
    createdAt: DateTime!
    updatedAt: DateTime!
  }

  type JerseyConnection {
    total: Int!
    pages: Int!
    edges: [JerseyEdge!]!
    pageInfo: PageInfo!
  }

  type JerseyNode {
    _id: ID!
    size: JerseySize!
    currentStatus: JerseyStatus!
    playerName: String!
    tournamentName: String!
  }

  type JerseyEdge {
    node: JerseyNode!
    cursor: String!
  }

  input CreateJerseyStatusLogInput {
    status: JerseyStatus!
    dateUpdated: DateTime!
  }

  input CreateJerseyInput {
    size: JerseySize!
    statuses: [CreateJerseyStatusLogInput]
    player: ID!
    tournament: ID!
  }

  input UpdateJerseyStatusLogInput {
    status: JerseyStatus
    dateUpdated: DateTime
  }

  input UpdateJerseyInput {
    _id: ID!
    size: JerseySize
    statuses: [UpdateJerseyStatusLogInput]
    player: ID
    tournament: ID
  }

  type Query {
    jersey(_id: ID!): Jersey!
    jerseys(
      first: Int
      after: String
      search: String
      filter: [Filter]
      sort: Sort
    ): JerseyConnection!
  }

  type Mutation {
    createJersey(input: CreateJerseyInput!): Response!
    updateJersey(input: UpdateJerseyInput!): Response!
    deleteJersey(_id: ID!): Response!
  }

  enum JerseyEventType {
    CREATE
    UPDATE
    DELETE
  }

  type JerseyEvent {
    type: JerseyEventType!
    jersey: Jersey!
  }

  type Subscription {
    jerseyChanged: JerseyEvent!
  }
`
