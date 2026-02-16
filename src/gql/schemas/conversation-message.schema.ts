import { gql } from "graphql-tag"

export default gql`
  enum Sender {
    AGENT
    CUSTOMER
  }

  type Customer {
    name: String
    email: String
  }

  type OTP {
    code: String
    expiresAt: DateTime
  }

  type Conversation {
    _id: ID!
    customer: Customer
    assignedAgent: User
    otps: [OTP]
    lastMessage: Message
  }

  type MessageAttachment {
    url: String
    type: String
    size: Int
  }

  type Message {
    conversation: Conversation
    text: String
    agent: User
    attachment: MessageAttachment
    sentAt: DateTime
    receivedAt: DateTime
  }
`
