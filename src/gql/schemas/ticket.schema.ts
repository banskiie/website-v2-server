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

  type Mutation {
    addTicketUserName(_id: ID!, string: String!): Response!
    sendOTP(email: String!): Response!
    verifyOTP(email: String!, code: String!): Response!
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
