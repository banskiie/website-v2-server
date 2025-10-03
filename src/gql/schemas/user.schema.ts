import { gql } from "graphql-tag"

export default gql`
  enum Role {
    ADMIN
    ORGANIZER
    USER
    APPROVER
    SUPPORT
    ACCOUNTING
  }

  type User {
    _id: ID!
    name: String!
    email: String!
    contactNumber: String!
    username: String!
    password: String!
    role: Role!
    createdAt: String!
    updatedAt: String!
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
    name: String!
    email: String!
    contactNumber: String!
    username: String!
    role: Role!
  }

  type Query {
    user(_id: ID!): User!
    users: [User!]!
  }

  type Mutation {
    createUser(input: CreateUserInput!): User!
    updateUser(input: UpdateUserInput!): User!
    deleteUser(_id: ID!): Boolean!
  }
`
