import { gql } from "graphql-tag"

export default gql`
  type Comment {
    content: String!
    by: User!
  }

  type Video {
    _id: ID!
    title: String!
    players: [Player!]
    youtubeUrl: String!
    youtubeId: String!
    description: String
    dateUploaded: DateTime!
    uploadedBy: User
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
    youtubeId: String!
    dateUploaded: DateTime!
    players: [Player]
  }

  type VideoEdge {
    node: VideoNode!
    cursor: String!
  }

  input CommentInput {
    content: String!
    by: ID!
  }

  input UploadVideoInput {
    title: String!
    players: [ID]
    description: String
    youtubeUrl: String!
    youtubeId: String!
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
    uploadVideo(input: UploadVideoInput!): Response!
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
