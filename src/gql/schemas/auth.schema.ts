import { gql } from "graphql-tag"

export default gql`
  type AuthData {
    refreshToken: String
    accessToken: String
    user: User
  }

  type AuthResponse {
    ok: Boolean!
    message: String
    data: AuthData
  }

  type RefreshTokenData {
    accessToken: String
  }

  type RefreshTokenResponse {
    ok: Boolean!
    message: String
    data: RefreshTokenData
  }

  type Query {
    me: User!
  }

  type Mutation {
    signIn(
      username: String!
      password: String!
      rememberMe: Boolean!
    ): AuthResponse!
    signOut(token: String!): Response!
    refreshToken(token: String!): AuthResponse!
  }
`
