import { gql } from "graphql-tag"

export default gql`
  type Video {
    _id: ID!
    title: String!
    players: [Player!]
    dateUploaded: DateTime!
    createdAt: DateTime!
    updatedAt: DateTime!
  }

  type VideoConnection {
    total: Int!
    pages: Int!
    edges: [VideoEdge!]!
    pageInfo: PageInfo!
  }

  type VideoNode {
    _id: ID!
    title: String!
    players: [Player!]
    dateUploaded: DateTime!
  }

  type VideoEdge {
    node: VideoNode!
    cursor: String!
  }

  input UploadVideoInput {
    title: String!
    players: [ID]
    dateUploaded: DateTime!
  }

  type Query {
    video(_id: ID!): Video!
    videos(
      first: Int
      after: String
      search: String
      filter: [Filter]
      sort: Sort
    ): VideoConnection!
  }

  type Mutation {
    createVideo(input: UploadVideoInput!): Response!
  }

  enum VideoEventType {
    UPLOAD
    UPDATE
  }

  type VideoEvent {
    type: VideoEventType!
    video: VideoNode
  }

  type Subscription {
    videoChanged: VideoEvent!
  }
`
