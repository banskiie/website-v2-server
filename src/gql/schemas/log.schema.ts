import { gql } from "graphql-tag"

export default gql`
  type Log {
    _id: ID!
    user: User!
    action: String!
    createdAt: DateTime!
    updatedAt: DateTime!
  }

  type LogConnection {
    total: Int!
    pages: Int!
    edges: [LogEdge!]!
    pageInfo: PageInfo!
  }

  type LogNode {
    _id: ID!
    action: String!
    user: User!
    createdAt: DateTime!
    updatedAt: DateTime!
  }

  type LogEdge {
    node: LogNode!
    cursor: String!
  }

  input LogInput {
    user: ID!
    action: String!
  }

  type Query {
    logs(
      first: Int!
      after: String
      search: String
      filter: [Filter]
      sort: Sort
    ): LogConnection!
    log(_id: ID!): Log
  }

  type Mutation {
    createLog(input: LogInput!): Log!
  }

  enum LogEventType {
    CREATE
    UPDATE
    DELETE
  }

  type LogEvent {
    type: LogEventType!
    log: Log!
  }

  type Subscription {
    logChanged: LogEvent!
  }
`