import { gql } from "graphql-tag"

export default gql`
  enum TicketSender {
    SUPPORT
    USER
  }

  type TicketConversation {
    sender: TicketSender!
    agent: User
    message: String!
    timestamp: String!
  }

  type Ticket {
    _id: ID!
    email: String!
    name: String
    assignedTo: User
    conversation: [TicketConversation!]!
    total: Int
    hasNewMessage: Boolean
    lastSentAt: String
  }

  type TicketConnection {
    total: Int!
    pages: Int!
    edges: [TicketEdge!]!
    pageInfo: PageInfo!
  }

  type TicketNode {
    _id: ID!
    email: String!
  }

  type TicketEdge {
    node: TicketNode!
    cursor: String!
  }

  input CreateTicketInput {
    supportUser: ID!
    ticketType: String!
  }

  type Query {
    ticket(_id: ID!, first: Int!): Ticket!
  }

  type VerifyResponse {
    ok: Boolean!
    message: String!
    ticket: Ticket!
  }

  type Mutation {
    addTicketUserName(email: String!, name: String!): Response!
    sendOTP(email: String!): Response!
    verifyOTP(email: String!, code: String!): VerifyResponse!
    sendUserMessage(email: String!, message: String!): Response!
    sendAgentMessage(_id: ID!, agentId: ID!, message: String!): Response!
  }

  type LatestMessage {
    sender: TicketSender!
    agent: User
    message: String!
    timestamp: String!
  }

  type NewMessagePayload {
    ticketId: ID!
    latestMessage: LatestMessage!
  }

  type Subscription {
    newMessage(_id: ID!): NewMessagePayload!
  }
`
