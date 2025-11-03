import { gql } from "graphql-tag"

export default gql`
  enum Role {
    ADMIN
    ORGANIZER
    USER
    LEVELLER
    SUPPORT
    ACCOUNTING
  }

  type Device {
    ip: String!
    userAgent: String!
    browser: String!
    os: String!
    device: String!
    lastLogin: DateTime!
    lastLogout: DateTime
  }

  type User {
    _id: ID!
    name: String!
    email: String!
    contactNumber: String!
    username: String!
    role: Role!
    isActive: Boolean!
    devices: [Device]
    createdAt: DateTime!
    updatedAt: DateTime!
  }

  type UserConnection {
    total: Int!
    pages: Int!
    edges: [UserEdge!]!
    pageInfo: PageInfo!
  }

  type UserNode {
    _id: ID!
    name: String!
    username: String!
    email: String!
    role: Role!
    isActive: Boolean!
  }

  type UserEdge {
    node: UserNode!
    cursor: String!
  }

  input CreateUserInput {
    name: String!
    email: String!
    contactNumber: String!
    username: String!
    role: Role!
  }

  input UpdateUserInput {
    _id: ID!
    name: String
    email: String
    contactNumber: String
    username: String
    role: Role
  }

  input BatchChangeUserStatusInput {
    _ids: [ID!]!
    isActive: Boolean!
  }

  type Query {
    user(_id: ID!): User!
    users(
      first: Int
      after: String
      search: String
      filter: [Filter]
      sort: Sort
    ): UserConnection!
    userOptions: [Option!]!
  }

  type Mutation {
    createUser(input: CreateUserInput!): Response!
    updateUser(input: UpdateUserInput!): Response!
    changeUserStatus(_id: ID!): Response!
    batchChangeUserStatus(input: BatchChangeUserStatusInput!): Response!
    deleteUser(_id: ID!): Response!
  }

  enum UserEventType {
    CREATE
    UPDATE
    DELETE
    BATCH_UPDATE
  }

  type UserEvent {
    type: UserEventType!
    user: UserNode
    users: [UserNode]
  }

  type Subscription {
    userChanged: UserEvent!
  }
`
