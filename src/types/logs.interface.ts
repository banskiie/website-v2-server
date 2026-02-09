import { Document, Types } from "mongoose";
import type { IUser } from "./user.interface.js";


export interface ILog extends Document {
    _id: Types.ObjectId
    user: IUser
    action: string
}

export interface ILogInput extends Request {
    _id?: Types.ObjectId
    user: Types.ObjectId
    action: string
}