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
    name: String
    lastSentAt: DateTime
    hasNewMessage: Boolean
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
    ticket(_id: ID!, first: Int!, viewer: TicketSender!): Ticket!
    tickets(
      first: Int
      after: String
      search: String
      filter: [Filter]
      sort: Sort
    ): TicketConnection!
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

  enum TicketEventType {
    CREATE
    UPDATE
  }

  type TicketEvent {
    type: TicketEventType!
    ticket: TicketNode
  }

  type Subscription {
    newMessage(_id: ID!): NewMessagePayload!
    ticketUpdated: TicketEvent!
  }
`
