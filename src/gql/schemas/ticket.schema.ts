import { gql } from "graphql-tag"

export default gql`
  enum TicketSender {
    SUPPORT
    USER
  }

  type TicketConversation {
    sender: TicketSender
    agent: User
    message: String
    timestamp: String
    readBy: [TicketSender]
  }

  type Ticket {
    _id: ID!
    email: String!
    name: String
    assignedTo: User
    conversation: [TicketConversation]
    total: Int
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
    hasNewMessages: Boolean!
    lastMessageSent: String
    assignedAgent: String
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
    ticketAgent(_id: ID!): Ticket!
  }

  type VerifyResponse {
    ok: Boolean!
    message: String!
    ticket: Ticket!
  }

  type Mutation {
    addTicketUserName(email: String!, name: String!): Response!
    assignTicket(_id: ID!, agentId: ID!): Response!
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
    ASSIGN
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
