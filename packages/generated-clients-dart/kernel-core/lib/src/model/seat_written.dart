//
// AUTO-GENERATED FILE, DO NOT MODIFY!
//

// ignore_for_file: unused_element
import 'package:built_value/built_value.dart';
import 'package:built_value/serializer.dart';

part 'seat_written.g.dart';

/// SeatWritten
///
/// Properties:
/// * [id] 
/// * [rowVersion] 
/// * [conferredRoleKey] 
@BuiltValue()
abstract class SeatWritten implements Built<SeatWritten, SeatWrittenBuilder> {
  @BuiltValueField(wireName: r'id')
  String get id;

  @BuiltValueField(wireName: r'rowVersion')
  int get rowVersion;

  @BuiltValueField(wireName: r'conferredRoleKey')
  String? get conferredRoleKey;

  SeatWritten._();

  factory SeatWritten([void updates(SeatWrittenBuilder b)]) = _$SeatWritten;

  @BuiltValueHook(initializeBuilder: true)
  static void _defaults(SeatWrittenBuilder b) => b;

  @BuiltValueSerializer(custom: true)
  static Serializer<SeatWritten> get serializer => _$SeatWrittenSerializer();
}

class _$SeatWrittenSerializer implements PrimitiveSerializer<SeatWritten> {
  @override
  final Iterable<Type> types = const [SeatWritten, _$SeatWritten];

  @override
  final String wireName = r'SeatWritten';

  Iterable<Object?> _serializeProperties(
    Serializers serializers,
    SeatWritten object, {
    FullType specifiedType = FullType.unspecified,
  }) sync* {
    yield r'id';
    yield serializers.serialize(
      object.id,
      specifiedType: const FullType(String),
    );
    yield r'rowVersion';
    yield serializers.serialize(
      object.rowVersion,
      specifiedType: const FullType(int),
    );
    yield r'conferredRoleKey';
    yield object.conferredRoleKey == null ? null : serializers.serialize(
      object.conferredRoleKey,
      specifiedType: const FullType.nullable(String),
    );
  }

  @override
  Object serialize(
    Serializers serializers,
    SeatWritten object, {
    FullType specifiedType = FullType.unspecified,
  }) {
    return _serializeProperties(serializers, object, specifiedType: specifiedType).toList();
  }

  void _deserializeProperties(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
    required List<Object?> serializedList,
    required SeatWrittenBuilder result,
    required List<Object?> unhandled,
  }) {
    for (var i = 0; i < serializedList.length; i += 2) {
      final key = serializedList[i] as String;
      final value = serializedList[i + 1];
      switch (key) {
        case r'id':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(String),
          ) as String;
          result.id = valueDes;
          break;
        case r'rowVersion':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType(int),
          ) as int;
          result.rowVersion = valueDes;
          break;
        case r'conferredRoleKey':
          final valueDes = serializers.deserialize(
            value,
            specifiedType: const FullType.nullable(String),
          ) as String?;
          if (valueDes == null) continue;
          result.conferredRoleKey = valueDes;
          break;
        default:
          unhandled.add(key);
          unhandled.add(value);
          break;
      }
    }
  }

  @override
  SeatWritten deserialize(
    Serializers serializers,
    Object serialized, {
    FullType specifiedType = FullType.unspecified,
  }) {
    final result = SeatWrittenBuilder();
    final serializedList = (serialized as Iterable<Object?>).toList();
    final unhandled = <Object?>[];
    _deserializeProperties(
      serializers,
      serialized,
      specifiedType: specifiedType,
      serializedList: serializedList,
      unhandled: unhandled,
      result: result,
    );
    return result.build();
  }
}

